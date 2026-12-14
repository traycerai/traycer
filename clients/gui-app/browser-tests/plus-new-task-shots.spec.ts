import { expect, test, type Page } from "@playwright/test";

import { centreOf, fixture, nextFrames } from "./support/fixtures.ts";
import {
  MODES,
  PHONES,
  holdFinger,
  openDrawer,
  rowOf,
} from "./support/mobile-drawer.ts";

// Pictures of the plain "New task in …" + button and the Factory checkbox in a
// task row's Labels submenu, in dark and light, on desktop (1280) and phone
// (390). Saved with the test's output path:
//   plus-desktop-dark.png, plus-desktop-light.png,
//   plus-phone-dark.png, plus-phone-light.png,
//   labels-factory-desktop-dark.png, labels-factory-desktop-light.png,
//   labels-factory-phone-dark.png, labels-factory-phone-light.png.

const DESKTOP = { width: 1280, height: 800 } as const;
const PHONE = PHONES[0];
const BROWSER_MODE = MODES[0];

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

    test.describe("phone 390", () => {
      test.use({
        viewport: { width: PHONE.width, height: PHONE.height },
        deviceScaleFactor: 1,
      });

      test("task-list drawer: section + is named New task in … with no menu open", async ({
        page,
      }, testInfo) => {
        await openDrawer(page, BROWSER_MODE, null);
        await expectTheme(page, theme);

        const drawer = page.getByTestId("mobile-task-list");
        const plus = drawer
          .locator("[data-task-list-section]")
          .first()
          .getByRole("button", { name: /^New task in / });
        await expect(plus).toBeVisible();
        await expect(page.getByRole("menu")).toHaveCount(0);

        await page.screenshot({
          path: testInfo.outputPath(`plus-phone-${theme}.png`),
        });
      });

      test.describe("by touch", () => {
        test.use({ hasTouch: true });

        test("long-pressing a drawer row and tapping Labels shows the Factory checkbox", async ({
          page,
        }, testInfo) => {
          await openDrawer(page, BROWSER_MODE, null);
          await expectTheme(page, theme);

          const box = await rowOf(page, "Onboarding copy").boundingBox();
          expect(box).not.toBeNull();
          if (box === null) throw new Error("no row");
          const finger = await holdFinger(
            page,
            { x: 86, y: box.y + box.height / 2 },
            900,
          );
          await expect(page.getByRole("menu").first()).toBeVisible();
          await finger.lift();
          await nextFrames(page, 10);

          await page.getByRole("menuitem", { name: "Labels" }).tap();
          await expect(page.getByRole("menu")).toHaveCount(2);
          await expect(
            page
              .getByRole("menu")
              .last()
              .getByRole("menuitemcheckbox", { name: /Factory/ }),
          ).toBeVisible();
          await nextFrames(page, 4);

          await page.screenshot({
            path: testInfo.outputPath(`labels-factory-phone-${theme}.png`),
          });
        });
      });
    });
  });
}
