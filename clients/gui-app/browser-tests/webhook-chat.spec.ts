import { expect, test, type Locator } from "@playwright/test";
import { fixture, nextFrames } from "./support/fixtures.ts";

const SCENES = [
  "c-ask",
  "s-addfail",
  "c-url",
  "c-notnow",
  "l-gone",
  "c-propose",
  "c-propose-yes",
  "c-propose-no",
  "c-allowed",
  "c-url-on",
  "c-tested",
  "c-used",
  "c-paused",
  "c-missed",
  "c-resumed",
  "c-show",
  "s-offline",
  "s-nokey",
  "s-wrongkey",
  "s-sig",
  "l-recard",
  "l-tool",
  "l-straight",
  "c-arrives",
  "e-any",
  "long-text",
] as const;

const MIN_TOUCH_PX = 43.5;

/** How tall the area is that a finger can press, the room around it included. */
function fingerHeight(button: Locator): Promise<number> {
  return button.evaluate((element) => {
    const box = element.getBoundingClientRect();
    const x = box.x + box.width / 2;
    const middle = box.y + box.height / 2;
    const reach = (step: number): number => {
      let y = middle;
      while (element.contains(document.elementFromPoint(x, y + step))) {
        y += step;
      }
      return Math.abs(y - middle);
    };
    return reach(-0.5) + reach(0.5);
  });
}

for (const form of [
  { width: 1200, height: 760, touch: false },
  { width: 390, height: 844, touch: true },
]) {
  test.describe(`webhooks in the chat at ${String(form.width)}px`, () => {
    test.use({
      viewport: { width: form.width, height: form.height },
      hasTouch: form.touch,
      colorScheme: "dark",
    });

    for (const scene of SCENES) {
      test(`${scene} fits its column`, async ({ page }, testInfo) => {
        await page.goto(`${fixture("webhook-chat")}?scene=${scene}`);
        const column = page.getByTestId("webhook-scene");
        await expect(column).toBeVisible();
        await nextFrames(page, 2);
        const overflow = await column.evaluate(
          (element) => element.scrollWidth - element.clientWidth,
        );
        expect(overflow).toBeLessThanOrEqual(0);
        if (form.touch) {
          // The status line's words are a link in a line of text.
          const buttons = column.locator(
            "button:not(:disabled):not([data-testid=webhook-status] *)",
          );
          for (const button of await buttons.all()) {
            expect(
              await fingerHeight(button),
              (await button.textContent()) ?? "button",
            ).toBeGreaterThanOrEqual(MIN_TOUCH_PX);
          }
        }
        const path = testInfo.outputPath(`${scene}-${String(form.width)}.png`);
        await page.screenshot({ path });
        await testInfo.attach(scene, { path, contentType: "image/png" });
      });
    }
  });
}
