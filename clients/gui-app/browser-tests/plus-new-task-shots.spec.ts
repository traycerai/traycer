import { expect, test, type Page } from "@playwright/test";

import {
  centreOf,
  fixture,
  nextFrames,
  settledLayer,
  waitForFiniteAnimations,
} from "./support/fixtures.ts";

// Pictures of a task row's Labels submenu, in dark and light, on desktop
// (1280). Factory is a task's type, not a label, so neither the submenu nor the
// row's menu offers it. Saved with the test's output path:
//   labels-desktop-dark.png, labels-desktop-light.png.

const DESKTOP = { width: 1280, height: 800 } as const;

async function expectTheme(page: Page, theme: "dark" | "light"): Promise<void> {
  if (theme === "dark") {
    await expect(page.locator("html")).toHaveClass(/\bdark\b/);
  } else {
    await expect(page.locator("html")).not.toHaveClass(/\bdark\b/);
  }
}

for (const theme of ["dark", "light"] as const) {
  test.describe(theme, () => {
    test.use({ colorScheme: theme });

    test.describe("desktop 1280", () => {
      test.use({ viewport: DESKTOP });

      test("task row context menu: Labels opens beside its row, without Factory or Type", async ({
        page,
      }, testInfo) => {
        await page.goto(`${fixture("side-tab-strip")}?edge=left`);
        await page.waitForFunction(
          "window.__sideTabStripProbe?.ready === true",
        );
        await nextFrames(page, 4);
        await expectTheme(page, theme);

        const row = page.locator("[data-task-list-row]").first();
        await expect(row).toBeVisible();
        const { x, y } = await centreOf(row);
        await page.mouse.click(x, y, { button: "right" });
        await settledLayer(page, page.getByRole("menu").first());

        await page.getByRole("menuitem", { name: "Labels" }).hover();
        await expect(page.getByRole("menu")).toHaveCount(2);
        await expect(page.getByRole("menu").getByText("Factory")).toHaveCount(
          0,
        );
        await expect(
          page.getByRole("menuitem", { name: "Type", exact: true }),
        ).toHaveCount(0);
        await waitForFiniteAnimations(page);

        // On desktop the submenu opens beside its Labels row, not over it.
        const rowBox = await page
          .getByRole("menuitem", { name: "Labels", exact: true })
          .boundingBox();
        const submenuBox = await page.getByRole("menu").last().boundingBox();
        expect(rowBox).not.toBeNull();
        expect(submenuBox).not.toBeNull();
        if (rowBox === null || submenuBox === null) throw new Error("no menu");
        const rowRight = rowBox.x + rowBox.width;
        expect(submenuBox.x).toBeGreaterThanOrEqual(rowRight - 1);
        expect(submenuBox.x).toBeLessThanOrEqual(rowRight + 8);

        await page.screenshot({
          path: testInfo.outputPath(`labels-desktop-${theme}.png`),
        });
      });
    });
  });
}
