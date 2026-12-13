import { expect, test, type Page } from "@playwright/test";
import { fixture, nextFrames } from "./support/fixtures.ts";

async function openBots(page: Page, drawer: boolean): Promise<void> {
  await page.goto(
    `${fixture("task-panel-tabs")}?thread=1&drawer=${drawer ? "1" : "0"}`,
  );
  await expect(page.getByTestId("task-panel-bots-search-input")).toBeVisible();
  await nextFrames(page, 4);
}

test.describe("Bots panel task search on desktop", () => {
  test.use({ viewport: { width: 1280, height: 800 } });

  test("replaces title and message results, marks snippets, and Escape restores the list", async ({
    page,
  }) => {
    await openBots(page, false);
    const input = page.getByTestId("task-panel-bots-search-input");
    await expect(
      page.getByTestId("task-panel-bots-search-results"),
    ).toHaveCount(0);
    await expect(page.getByTestId("task-panel-bots-search-result")).toHaveCount(
      0,
    );

    let reachedSearch = false;
    for (let step = 0; step < 12 && !reachedSearch; step += 1) {
      await page.keyboard.press("Tab");
      reachedSearch = await input.evaluate(
        (node) => node === document.activeElement,
      );
    }
    expect(reachedSearch).toBe(true);
    await page.keyboard.type("review");
    await expect(
      page
        .getByTestId("task-panel-bots-search-result")
        .filter({ hasText: "Review thread" }),
    ).toBeVisible();
    // A worker that matches by title is the tree's row under Results, not a
    // list result.
    await expect(
      page
        .getByRole("region", { name: "Results" })
        .getByTestId("epic-sidebar-item-task-panel-tabs-agent")
        .filter({ hasText: "Release reviewer" }),
    ).toBeVisible();
    await expect(
      page
        .getByTestId("task-panel-bots-search-result")
        .filter({ hasText: "Release reviewer" }),
    ).toHaveCount(0);

    await input.fill("");
    await input.focus();
    await page.keyboard.type("needle");
    const hit = page.getByTestId("task-panel-bots-search-message");
    await expect(hit).toBeVisible();
    await expect(hit.locator("mark")).toHaveText("needle");
    await expect(page.getByTestId("task-panel-bots-search-result")).toHaveCount(
      1,
    );

    await input.press("Escape");
    await expect(input).toHaveValue("");
    await expect(
      page.getByTestId("task-panel-bots-search-results"),
    ).toHaveCount(0);
    await expect(
      page.getByText("Release helper", { exact: true }),
    ).toBeVisible();
  });
});

test.describe("Bots panel task search in the phone drawer", () => {
  test.use({
    viewport: { width: 390, height: 740 },
    isMobile: true,
    hasTouch: true,
    deviceScaleFactor: 1,
  });

  test("keeps a touch-sized hit target and scrolls the last result into view", async ({
    page,
  }) => {
    await openBots(page, true);
    const input = page.getByTestId("task-panel-bots-search-input");
    const inputBox = await input.boundingBox();
    if (inputBox === null) throw new Error("search input has no layout box");
    expect(inputBox.height).toBeGreaterThanOrEqual(43.5);
    await input.focus();
    await page.keyboard.type("needle");
    const result = page.getByTestId("task-panel-bots-search-result").last();
    const message = page.getByTestId("task-panel-bots-search-message");
    await expect(message).toBeVisible();
    const box = await message.boundingBox();
    if (box === null) throw new Error("message hit has no layout box");
    expect(box.height).toBeGreaterThanOrEqual(43.5);

    for (const row of await page
      .getByTestId("task-panel-bots-search-result")
      .all()) {
      const rowBox = await row.locator(":scope > button").boundingBox();
      if (rowBox === null) throw new Error("result row has no layout box");
      expect(rowBox.height).toBeGreaterThanOrEqual(43.5);
    }
    await result.scrollIntoViewIfNeeded();
    await expect(result).toBeInViewport({ ratio: 0.9 });
    await expect(message.locator("mark")).toHaveText("needle");
    await page.getByTestId("task-panel-bots-search-input").press("Escape");
    await expect(page.getByTestId("task-panel-bots-search-input")).toHaveValue(
      "",
    );
    await expect(
      page.getByTestId("task-panel-bots-search-results"),
    ).toHaveCount(0);
    await expect(
      page.getByText("Release helper", { exact: true }),
    ).toBeVisible();
  });

  test("scrolls the last of many results above a shrunken viewport and leaves it the hit target", async ({
    page,
  }) => {
    await openBots(page, true);
    const input = page.getByTestId("task-panel-bots-search-input");
    await input.focus();
    await page.keyboard.type("many");
    const results = page.getByTestId("task-panel-bots-search-result");
    await expect(results).toHaveCount(15);
    // An open on-screen keyboard that resizes the page, as Android's does.
    await page.setViewportSize({ width: 390, height: 400 });
    const message = results
      .last()
      .getByTestId("task-panel-bots-search-message");
    await message.scrollIntoViewIfNeeded();
    await expect(message).toBeInViewport({ ratio: 1 });
    const box = await message.boundingBox();
    if (box === null) throw new Error("the last message hit has no layout box");
    expect(box.height).toBeGreaterThanOrEqual(43.5);
    const hitIsTarget = await message.evaluate((node) => {
      const rect = node.getBoundingClientRect();
      const top = document.elementFromPoint(
        rect.left + rect.width / 2,
        rect.top + rect.height / 2,
      );
      return top !== null && node.contains(top);
    });
    expect(hitIsTarget).toBe(true);
  });
});
