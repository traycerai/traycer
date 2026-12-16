import { expect, test } from "@playwright/test";

import { fixture } from "./support/fixtures.ts";

// A task's "⋯" on the phone's History list opens Labels as a sheet, with
// Factory first under System labels, marked System, and wholly on screen.
// This pins the row's place, not whether it can be pressed: the fixture's task
// list never loads, so the row is drawn disabled, and its states are the unit
// tests'. The fixture is the real History row for one cloud task; the
// pictures are attached, dark and light.

const TITLE = "Migrate the notification store";

for (const theme of ["dark", "light"] as const) {
  test.describe(`a phone History row's menu in ${theme}`, () => {
    test.use({
      viewport: { width: 390, height: 844 },
      colorScheme: theme,
    });

    test("offers Factory first under System labels in the Labels sheet, marked System and wholly on screen", async ({
      page,
    }, testInfo) => {
      await page.goto(`${fixture("history-row-organize")}?theme=${theme}`);
      await page.getByRole("button", { name: `Organize ${TITLE}` }).click();
      await page.getByRole("menuitem", { name: "Labels" }).click();

      const sheet = page.getByRole("dialog", { name: "Labels" });
      await expect(sheet).toBeVisible();
      const systemLabels = sheet.getByRole("group", { name: "System labels" });
      const factory = systemLabels.getByRole("checkbox", { name: /Factory/ });
      await expect(factory).toBeVisible();
      await expect(factory).toContainText("System");
      await expect(systemLabels.getByRole("checkbox").first()).toHaveText(
        /Factory/,
      );
      await factory.evaluate(async (element) => {
        const sheetElement = element.closest('[role="dialog"]');
        if (sheetElement === null)
          throw new Error("Factory is outside its sheet");
        let stableFrames = 0;
        let previous: DOMRect | null = null;
        while (stableFrames < 4) {
          await new Promise<void>((resolve) => {
            requestAnimationFrame(() => resolve());
          });
          const animations = sheetElement.getAnimations({ subtree: true });
          const animating = animations.some(
            (animation) =>
              animation.playState !== "finished" &&
              animation.playState !== "idle",
          );
          const current = element.getBoundingClientRect();
          if (
            animating ||
            previous === null ||
            current.x !== previous.x ||
            current.y !== previous.y ||
            current.width !== previous.width ||
            current.height !== previous.height
          ) {
            stableFrames = 0;
          } else {
            stableFrames += 1;
          }
          previous = current;
        }
      });

      const box = await factory.boundingBox();
      const viewport = page.viewportSize();
      if (box === null || viewport === null) throw new Error("no layout");
      expect(box.x).toBeGreaterThanOrEqual(0);
      expect(box.y).toBeGreaterThanOrEqual(0);
      expect(box.x + box.width).toBeLessThanOrEqual(viewport.width);
      expect(box.y + box.height).toBeLessThanOrEqual(viewport.height);

      await page.screenshot({
        path: testInfo.outputPath(`history-factory-phone-${theme}.png`),
      });
    });
  });
}
