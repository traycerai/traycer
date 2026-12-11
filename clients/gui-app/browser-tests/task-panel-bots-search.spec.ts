import { expect, test, type Page } from "@playwright/test";
import { fixture, nextFrames } from "./support/fixtures.ts";

declare global {
  interface Window {
    __taskPanelProbe?: {
      readonly ready: true;
      readonly getSearchRequestCount: () => number;
      readonly getSearchHostReadiness: () => {
        readonly hostReachable: boolean;
        readonly methodUnsupported: boolean;
      };
    };
  }
}

async function openBots(page: Page, drawer: boolean): Promise<void> {
  await page.goto(`${fixture("task-panel-tabs")}?drawer=${drawer ? "1" : "0"}`);
  await page.waitForFunction(() => window.__taskPanelProbe !== undefined);
  await expect(page.getByTestId("task-panel-bots-search-input")).toBeVisible();
  await nextFrames(page, 4);
}

async function typeSearch(page: Page, query: string): Promise<void> {
  await page.keyboard.type(query);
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
    await typeSearch(page, "review");
    await expect(
      page
        .getByTestId("task-panel-bots-search-result")
        .filter({ hasText: "Review thread" }),
    ).toBeVisible();
    await expect(
      page
        .getByTestId("task-panel-bots-search-result")
        .filter({ hasText: "Release reviewer" }),
    ).toBeVisible();

    await input.fill("");
    await input.focus();
    await typeSearch(page, "needle");
    const readiness = await page.evaluate(() =>
      window.__taskPanelProbe?.getSearchHostReadiness(),
    );
    expect(readiness).toEqual({
      hostReachable: true,
      methodUnsupported: false,
    });
    await page.waitForFunction(
      () => (window.__taskPanelProbe?.getSearchRequestCount() ?? 0) > 0,
      undefined,
      { timeout: 15_000 },
    );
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
    await typeSearch(page, "needle");
    const readiness = await page.evaluate(() =>
      window.__taskPanelProbe?.getSearchHostReadiness(),
    );
    expect(readiness).toEqual({
      hostReachable: true,
      methodUnsupported: false,
    });
    await page.waitForFunction(
      () => (window.__taskPanelProbe?.getSearchRequestCount() ?? 0) > 0,
      undefined,
      { timeout: 15_000 },
    );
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
});
