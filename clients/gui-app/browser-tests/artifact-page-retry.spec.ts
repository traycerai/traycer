import { expect, test } from "@playwright/test";
import { fixture } from "./support/fixtures.ts";

declare global {
  interface Window {
    artifactPageRetry?: {
      refuse: () => void;
      allow: () => void;
      boundaryReads: () => number;
      refresh: () => void;
    };
  }
}

for (const surface of ["desktop", "phone"] as const) {
  test(`${surface} stays parked at a page boundary when the error shifts the list`, async ({
    page,
  }) => {
    const phone = surface === "phone";
    await page.setViewportSize({ width: phone ? 390 : 900, height: 500 });
    await page.goto(
      `${fixture("artifact-page-retry")}?boundary${phone ? "&phone" : ""}`,
    );
    const pane = page.getByTestId("artifact-retry-pane");
    const scroller = phone
      ? pane.getByRole("tree")
      : pane.getByTestId("epic-artifact-tree-region");
    const rows = pane.getByRole("treeitem");
    const first = await rows.nth(0).boundingBox();
    const second = await rows.nth(1).boundingBox();
    const viewport = await scroller.boundingBox();
    if (first === null || second === null || viewport === null) {
      throw new Error("Missing artifact rows or scrollport");
    }
    const stride = second.y - first.y;
    const overscan = phone ? 12 : 8;
    const leadingInset = phone ? 0 : first.y - viewport.y;
    // With no error, overscan ends just inside the uncached second page.
    const requestedScrollTop = stride * (100.25 - overscan) + leadingInset;
    const scrollTop = await scroller.evaluate((element, offset) => {
      element.scrollTop = offset - element.clientHeight;
      return element.scrollTop;
    }, requestedScrollTop);
    const error = pane.getByTestId("epic-artifact-page-read-error");
    await expect(error).toBeVisible();
    const count = () =>
      page.evaluate(() => window.artifactPageRetry?.boundaryReads());
    await expect.poll(count).toBe(1);

    // Give layout and the range observers several frames to settle.
    const settleLayout = () =>
      page.evaluate(async () => {
        for (let frame = 0; frame < 5; frame += 1) {
          await new Promise<void>((resolve) =>
            requestAnimationFrame(() => resolve()),
          );
        }
      });
    await settleLayout();
    expect(await count()).toBe(1);
    await expect(error).toBeVisible();
    expect(await scroller.evaluate((element) => element.scrollTop)).toBe(
      scrollTop,
    );
    const firstDrawn = await rows.first().boundingBox();
    expect(firstDrawn?.y).toBeLessThanOrEqual(viewport.y);

    await page.evaluate(() => {
      window.artifactPageRetry?.allow();
      window.artifactPageRetry?.refresh();
    });
    await expect(error).toHaveCount(0);
    await expect.poll(count).toBe(2);
    await settleLayout();
    expect(await count()).toBe(2);
    expect(await scroller.evaluate((element) => element.scrollTop)).toBe(
      scrollTop,
    );
  });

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
