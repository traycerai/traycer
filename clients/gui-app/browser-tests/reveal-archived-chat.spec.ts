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
// archived chat's id and sort above it in the tree. The reveal names the
// task's own row, so the teammate's row is never the one lit, whenever the
// cloud list arrives relative to the reveal: held until the pointer is
// released on the menu item, landing after the click, or failing first and
// recovering. The tree is hidden meanwhile so the request stays pending until
// the list is in.

interface CloudListProbe {
  readonly release: () => void;
  readonly refetch: () => void;
  readonly hideTree: (hidden: boolean) => void;
}

declare global {
  interface Window {
    __cloudListProbe?: CloudListProbe;
  }
}

type Timing =
  | "released on pointer-up"
  | "lands after the click"
  | "recovers after a failure";

const TIMINGS: ReadonlyArray<{
  readonly timing: Timing;
  readonly cloud: "hold" | "fail";
  readonly archive: "" | "&archive=all";
}> = [
  { timing: "released on pointer-up", cloud: "hold", archive: "" },
  { timing: "lands after the click", cloud: "hold", archive: "" },
  { timing: "recovers after a failure", cloud: "fail", archive: "" },
  { timing: "released on pointer-up", cloud: "hold", archive: "&archive=all" },
];

for (const { timing, cloud, archive } of TIMINGS) {
  const shown = archive === "" ? "" : " with all chats shown";
  test(`Reveal in Sidebar lights the archived chat's own row, never a same-id teammate's, when the cloud list ${timing}${shown}`, async ({
    page,
  }) => {
    await page.goto(
      `${fixture("workers-panel")}?archived=1&teammate=1&cloud=${cloud}${archive}`,
    );
    await page.waitForFunction(() => window.__cloudListProbe !== undefined);
    await expect(page.getByTestId("epic-chat-tree-region")).toBeVisible();
    await nextFrames(page, 4);
    // Records any moment either row is lit, however brief.
    await page.evaluate(() => {
      new MutationObserver((records) => {
        for (const record of records) {
          const target = record.target;
          if (
            !(target instanceof HTMLElement) ||
            target.dataset.sidebarRevealHighlighted !== "true"
          ) {
            continue;
          }
          if (
            target.dataset.testid === "epic-sidebar-cloud-item-wp-old-sweep"
          ) {
            document.documentElement.dataset.teammateRowLit = "true";
          }
          if (target.dataset.testid === "epic-sidebar-item-wp-old-sweep") {
            document.documentElement.dataset.ownRowLit = "true";
          }
        }
      }).observe(document.body, {
        subtree: true,
        attributes: true,
        attributeFilter: ["data-sidebar-reveal-highlighted"],
      });
    });
    const teammateRow = page.getByTestId(
      "epic-sidebar-cloud-item-wp-old-sweep",
    );

    await page.getByTestId("archived-chat-tab").click({ button: "right" });
    const item = page.getByRole("menuitem", { name: "Reveal in Sidebar" });
    await expect(item).toBeVisible();
    await page.evaluate(() => window.__cloudListProbe?.hideTree(true));

    if (timing === "released on pointer-up") {
      await page.evaluate(() => {
        document.addEventListener(
          "pointerup",
          () => window.__cloudListProbe?.release(),
          { once: true, capture: true },
        );
      });
    }
    await item.click();
    if (timing === "lands after the click") {
      await page.evaluate(() => window.__cloudListProbe?.release());
    }
    if (timing === "recovers after a failure") {
      await page.evaluate(() => window.__cloudListProbe?.refetch());
    }
    await nextFrames(page, 6);
    await page.evaluate(() => window.__cloudListProbe?.hideTree(false));

    await expect(page.locator("html")).toHaveAttribute(
      "data-own-row-lit",
      "true",
    );
    await expect(teammateRow).toBeVisible();
    await settled(page);
    await expect(page.locator("html")).not.toHaveAttribute(
      "data-teammate-row-lit",
      "true",
    );
  });
}
