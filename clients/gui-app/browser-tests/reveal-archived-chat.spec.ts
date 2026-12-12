import { expect, test, type Page, type TestInfo } from "@playwright/test";

import { fixture, nextFrames } from "./support/fixtures.ts";

// An archived chat's tab offers Reveal in Sidebar on desktop, and choosing it
// brings the chat's row into the Agents tree: the tree shows every bot with
// Working off. The fixture opens the chat's tab, with another bot picked and
// Working on, so the row is out of the tree until the reveal. The menu is the
// real tab menu in a fixture over the Workers panel.

declare global {
  interface Window {
    __workersPanelProbe?: { readonly ready: true };
  }
}

test.use({
  viewport: { width: 1280, height: 800 },
  colorScheme: "dark",
});

const TITLE = "Old screenshot sweep";

async function picture(
  page: Page,
  testInfo: TestInfo,
  name: string,
): Promise<void> {
  await page.screenshot({ path: testInfo.outputPath(name) });
}

test("Reveal in Sidebar on an archived chat's tab shows its row in the Agents tree", async ({
  page,
}, testInfo) => {
  await page.goto(`${fixture("workers-panel")}?archived=1`);
  await page.waitForFunction(() => window.__workersPanelProbe?.ready === true);
  await expect(page.getByTestId("epic-chat-tree-region")).toBeVisible();
  await expect(page.locator("html")).toHaveClass(/\bdark\b/);
  await nextFrames(page, 4);

  const row = page.getByRole("treeitem").filter({ hasText: TITLE });
  await expect(row).toHaveCount(0);

  await page.getByTestId("archived-chat-tab").click({ button: "right" });
  const item = page.getByRole("menuitem", { name: "Reveal in Sidebar" });
  await expect(item).toBeVisible();
  await nextFrames(page, 2);
  await picture(page, testInfo, "menu-archived-chat-dark.png");

  await item.click();
  await expect(page.getByRole("combobox", { name: "Bot" })).toContainText(
    "All bots",
  );
  await expect(page.getByRole("switch", { name: "Working" })).not.toBeChecked();
  await expect(row).toBeVisible();
  await expect(row).toContainText("Archived");
  await nextFrames(page, 4);
  await picture(page, testInfo, "revealed-archived-row-dark.png");
});
