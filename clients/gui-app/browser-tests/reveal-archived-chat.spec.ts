import { expect, test, type Page, type TestInfo } from "@playwright/test";

import { fixture, nextFrames } from "./support/fixtures.ts";

// An archived chat's tab offers Reveal in Sidebar on desktop, and choosing it
// brings the chat's row into the Agents tree: the tree shows every bot with
// Working off. The fixture opens the chat's tab, with another bot picked and
// Working on, so the row is out of the tree until the reveal. The menu is the
// real tab menu in a fixture over the Workers panel.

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

// Rows that leave the tree slide away for a moment, so a picture taken as the
// reveal lands shows them mid-move. Waits until the tree's rows have kept the
// same count and positions for ten frames in a row.
async function settled(page: Page): Promise<void> {
  await page.evaluate(
    () =>
      new Promise<void>((resolve) => {
        let previous = "";
        let steady = 0;
        const check = (): void => {
          const rows = Array.from(
            document.querySelectorAll('[role="treeitem"]'),
          ).map((element) => Math.round(element.getBoundingClientRect().top));
          const key = rows.join(",");
          steady = key === previous ? steady + 1 : 0;
          previous = key;
          if (steady >= 10) {
            resolve();
            return;
          }
          requestAnimationFrame(check);
        };
        requestAnimationFrame(check);
      }),
  );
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
  const target = page.locator('[data-sidebar-node-id="wp-old-sweep"]');
  await expect(target).toHaveAttribute(
    "data-sidebar-reveal-highlighted",
    "true",
  );
  await expect(target).toBeInViewport({ ratio: 1 });
  await settled(page);
  await picture(page, testInfo, "revealed-archived-row-dark.png");
});

// A fork keeps its source's chat id, so a teammate's chat can share the
// archived chat's id and sort above it in the tree. The reveal lands on the
// first row with the id: it must never flash the teammate's.
for (const archive of ["", "&archive=all"]) {
  test(`Reveal in Sidebar never highlights a teammate's chat that shares the archived chat's id${archive === "" ? "" : " with all chats shown"}`, async ({
    page,
  }) => {
    await page.goto(
      `${fixture("workers-panel")}?archived=1&teammate=1${archive}`,
    );
    await page.waitForFunction(
      () => window.__workersPanelProbe?.ready === true,
    );
    await expect(page.getByTestId("epic-chat-tree-region")).toBeVisible();
    await nextFrames(page, 4);
    const teammateRow = page.getByTestId(
      "epic-sidebar-cloud-item-wp-old-sweep",
    );
    const teammateHighlighted = page.locator(
      '[data-testid="epic-sidebar-cloud-item-wp-old-sweep"][data-sidebar-reveal-highlighted="true"]',
    );
    const localRow = page.getByTestId("epic-sidebar-item-wp-old-sweep");

    await page.getByTestId("archived-chat-tab").click({ button: "right" });
    await expect(
      page.getByRole("menuitem", { name: "Close", exact: true }),
    ).toBeVisible();
    const item = page.getByRole("menuitem", { name: "Reveal in Sidebar" });
    if ((await item.count()) > 0) {
      await item.click();
      await expect(localRow).toHaveAttribute(
        "data-sidebar-reveal-highlighted",
        "true",
      );
    }
    await settled(page);

    await expect(teammateHighlighted).toHaveCount(0);

    // The fixture does draw the teammate's row: with every bot shown and
    // Working off it is in the tree, and no reveal lit it.
    await page.keyboard.press("Escape");
    await page.getByTestId("chat-tree-bot-picker").click();
    await page.getByRole("option", { name: /All bots/ }).click();
    const working = page.getByRole("switch", { name: "Working" });
    if (await working.isChecked()) await working.click();
    await expect(teammateRow).toBeVisible();
    await expect(teammateHighlighted).toHaveCount(0);
  });
}
