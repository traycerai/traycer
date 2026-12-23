import { expect, test } from "@playwright/test";

import { fixture } from "./support/fixtures.ts";

// A task's "⋯" on the phone's History list offers its type, Task or Factory,
// in the menu itself, with Factory marked System and wholly on screen. This
// pins the rows' place, not whether they can be pressed: that is the unit
// tests'. The fixture is the real History row for one cloud task; the pictures
// are attached, dark and light.

const TITLE = "Migrate the notification store";

for (const theme of ["dark", "light"] as const) {
  test.describe(`a phone History row's menu in ${theme}`, () => {
    test.use({
      viewport: { width: 390, height: 844 },
      colorScheme: theme,
    });

    test("offers Task and Factory as its type, Factory marked System and wholly on screen", async ({
      page,
    }, testInfo) => {
      await page.goto(`${fixture("history-row-organize")}?theme=${theme}`);
      await page.getByRole("button", { name: `Organize ${TITLE}` }).click();

      const menu = page.getByRole("menu");
      await expect(
        menu.getByRole("menuitemradio", { name: "Task" }),
      ).toBeVisible();
      const factory = menu.getByRole("menuitemradio", { name: /Factory/ });
      await expect(factory).toBeVisible();
      await expect(factory).toContainText("System");
      await factory.evaluate(async (element) => {
        const menuElement = element.closest('[role="menu"]');
        if (menuElement === null)
          throw new Error("Factory is outside its menu");
        let stableFrames = 0;
        let previous: DOMRect | null = null;
        while (stableFrames < 4) {
          await new Promise<void>((resolve) => {
            requestAnimationFrame(() => resolve());
          });
          const animations = menuElement.getAnimations({ subtree: true });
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
