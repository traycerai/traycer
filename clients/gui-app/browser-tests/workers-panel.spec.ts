import { expect, test, type Page } from "@playwright/test";

import { fixture, nextFrames } from "./support/fixtures.ts";

// The desktop column's Workers panel over a task of two bots. Picking one bot
// leaves its workers as the tree's top rows and draws no row for the bot
// itself: where rows sit and which level a row is are layout, so a real
// browser. Which rows the filter keeps, and its follow rule, are pinned in
// `chat-tree-workers-filter.test.tsx`.

declare global {
  interface Window {
    __workersPanelProbe?: {
      readonly ready: true;
      readonly reveal: (chatId: string) => void;
    };
  }
}

test.use({ viewport: { width: 1280, height: 800 } });

async function openPanel(page: Page, query: string): Promise<void> {
  await page.goto(`${fixture("workers-panel")}${query}`);
  await page.waitForFunction(() => window.__workersPanelProbe?.ready === true);
  await expect(page.getByTestId("epic-chat-tree-region")).toBeVisible();
  await nextFrames(page, 4);
}

test("with one bot picked, no row is drawn for it and its worker is a level-1 row", async ({
  page,
}) => {
  await openPanel(page, "");
  const bot = page.getByRole("treeitem", { level: 1 }).filter({
    hasText: "Docs writer",
  });
  await expect(bot).toBeVisible();
  await expect(
    page.getByRole("treeitem", { level: 2 }).filter({
      hasText: "API reference pass",
    }),
  ).toBeVisible();

  await page.getByTestId("chat-tree-bot-picker").click();
  await page.getByRole("option", { name: /Docs writer/ }).click();
  await nextFrames(page, 4);

  await expect(
    page.getByRole("treeitem").filter({ hasText: "Release helper" }),
  ).toHaveCount(0);
  await expect(
    page.getByRole("treeitem", { level: 1 }).filter({
      hasText: "API reference pass",
    }),
  ).toBeVisible();
  await expect(
    page.getByRole("treeitem", { level: 1 }).filter({
      hasText: /^Docs writer/,
    }),
  ).toHaveCount(0);
});

test("All bots brings the bot rows back", async ({ page }) => {
  await openPanel(page, "");
  await page.getByTestId("chat-tree-bot-picker").click();
  await page.getByRole("option", { name: /Docs writer/ }).click();
  await page.getByTestId("chat-tree-bot-picker").click();
  await page.getByRole("option", { name: /All bots/ }).click();
  await nextFrames(page, 4);

  await expect(
    page.getByRole("treeitem", { level: 1 }).filter({
      hasText: "Docs writer",
    }),
  ).toBeVisible();
  await expect(
    page.getByRole("treeitem", { level: 1 }).filter({
      hasText: "Release helper",
    }),
  ).toBeVisible();
});

test("a reveal in a long list scrolls to the row, which is drawn inside the panel", async ({
  page,
}) => {
  await openPanel(page, "?long=1");
  await page.getByTestId("chat-tree-bot-picker").click();
  await page.getByRole("option", { name: /Docs writer/ }).click();
  await nextFrames(page, 4);
  await expect(
    page.getByRole("treeitem").filter({ hasText: "Late worker" }),
  ).toBeVisible();

  await page.evaluate(() => {
    window.__workersPanelProbe?.reveal("wp-late");
  });
  await nextFrames(page, 10);

  const row = page.getByRole("treeitem").filter({ hasText: "Late worker" });
  await expect(row).toBeVisible();
  const region = await page.getByTestId("epic-chat-tree-region").boundingBox();
  const box = await row.boundingBox();
  if (region === null || box === null) throw new Error("no layout");
  expect(box.y).toBeGreaterThanOrEqual(region.y - 1);
  expect(box.y + box.height).toBeLessThanOrEqual(region.y + region.height + 1);
  await expect(
    page.getByRole("treeitem", { level: 1 }).filter({ hasText: "Docs writer" }),
  ).toBeVisible();
});
