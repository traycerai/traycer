import { expect, test, type Page } from "@playwright/test";

import { centreOf, fixture, nextFrames } from "./support/fixtures.ts";

// Pictures of the plain "New task in …" + button and the Factory checkbox in a
// task row's Labels submenu, in dark and light, on desktop (1280). Saved with
// the test's output path:
//   plus-desktop-dark.png, plus-desktop-light.png,
//   labels-factory-desktop-dark.png, labels-factory-desktop-light.png.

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

      test("one-section strip: hovering the switcher-row + shows the New task in Personal tooltip", async ({
        page,
      }, testInfo) => {
        await page.goto(
          `${fixture("app-column-top")}?placement=left&account=1&history=1&host=1&listing=1&ticked=personal`,
        );
        await page.waitForFunction(
          () => window.__appColumnTopProbe !== undefined,
        );
        await page.locator("main").waitFor();
        await page.evaluate(() => {
          window.__appColumnTopProbe?.openTabs(3);
        });
        await expect(
          page.locator("[data-task-list-section]").first(),
        ).toBeAttached();
        await nextFrames(page, 4);
        await expectTheme(page, theme);

        const plus = page
          .getByTestId("task-list-switcher-row-new")
          .getByRole("button", { name: "New task in Personal" });
        await expect(plus).toBeVisible();
        await plus.hover();
        await expect(
          page.getByRole("tooltip", { name: "New task in Personal" }),
        ).toBeVisible();
        await nextFrames(page, 4);

        await page.screenshot({
          path: testInfo.outputPath(`plus-desktop-${theme}.png`),
        });
      });

      test("task row context menu: Labels submenu shows the Factory checkbox", async ({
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
        await expect(page.getByRole("menu").first()).toBeVisible();

        await page.getByRole("menuitem", { name: "Labels" }).hover();
        await expect(page.getByRole("menu")).toHaveCount(2);
        await expect(
          page
            .getByRole("menu")
            .last()
            .getByRole("menuitemcheckbox", { name: /Factory/ }),
        ).toBeVisible();
        await nextFrames(page, 4);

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
          path: testInfo.outputPath(`labels-factory-desktop-${theme}.png`),
        });
      });
    });
  });
}
