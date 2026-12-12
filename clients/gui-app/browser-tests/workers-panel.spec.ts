import { expect, test, type Page } from "@playwright/test";

import { fixture, nextFrames } from "./support/fixtures.ts";

// The desktop column's Workers panel over a task of two bots. Picking one bot
// leaves its workers as the tree's top rows and draws no row for the bot
// itself: where rows sit and which level a row is are layout, so a real
// browser. Which rows the filter keeps, and its follow rule, are pinned in
// `chat-tree-workers-filter.test.tsx`.

declare global {
  interface Window {
    __workersPanelProbe?: { readonly ready: true };
  }
}

test.use({ viewport: { width: 1280, height: 800 } });

async function openPanel(page: Page): Promise<void> {
  await page.goto(fixture("workers-panel"));
  await page.waitForFunction(() => window.__workersPanelProbe?.ready === true);
  await expect(page.getByTestId("epic-chat-tree-region")).toBeVisible();
  await nextFrames(page, 4);
}

test("with one bot picked, no row is drawn for it and its worker is a level-1 row", async ({
  page,
}) => {
  await openPanel(page);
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
  await openPanel(page);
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
