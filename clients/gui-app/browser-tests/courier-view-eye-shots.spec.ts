import { expect, test, type Page, type TestInfo } from "@playwright/test";

import { fixture } from "./support/fixtures.ts";

// Dark screenshots of the view eye in a real bot chat tile and on New task:
// at rest, hovered (desktop) and just after a press, in both views, at 1280
// and 390 wide. The images are the run's output; nothing here asserts them.

const EYE = '[data-testid="courier-detailed-view-toggle"]';
const COMPOSER_AREA = '[data-testid="chat-tile"]';

type Variant = "desktop" | "phone";
const VARIANTS: ReadonlyArray<{
  readonly name: Variant;
  readonly width: number;
  readonly height: number;
}> = [
  { name: "desktop", width: 1280, height: 800 },
  { name: "phone", width: 390, height: 844 },
];

async function shot(
  page: Page,
  testInfo: TestInfo,
  name: string,
): Promise<void> {
  // Let the 150 ms opening finish before the picture is taken.
  await page.waitForTimeout(400);
  await page.screenshot({ path: testInfo.outputPath(`${name}.png`) });
}

for (const variant of VARIANTS) {
  test.describe(`${variant.name} ${String(variant.width)}`, () => {
    test.use({
      colorScheme: "dark",
      deviceScaleFactor: 1,
      viewport: { width: variant.width, height: variant.height },
      isMobile: variant.name === "phone",
      hasTouch: variant.name === "phone",
    });

    for (const detailed of [false, true]) {
      const view = detailed ? "detailed" : "focused";

      test(`bot chat in ${view} view: rest, hover, just switched`, async ({
        page,
      }, testInfo) => {
        await page.goto(
          `${fixture("courier-old-chat-eye")}?history=folded&theme=dark`,
        );
        await expect(page.locator(COMPOSER_AREA)).toBeVisible();
        const eye = page.locator(EYE);
        await expect(eye).toBeVisible();
        if (detailed) {
          await eye.click();
          await expect(eye).toHaveAttribute("aria-pressed", "true");
        }
        await page.mouse.move(2, 2);
        await expect(eye).toHaveAttribute("data-open", "false");
        await shot(page, testInfo, `${view}-rest`);

        if (variant.name === "desktop") {
          await eye.hover();
          await expect(eye).toHaveAttribute("data-open", "true");
          await shot(page, testInfo, `${view}-hover`);
          await page.mouse.move(2, 2);
        }

        await eye.click();
        await page.mouse.move(2, 2);
        await expect(eye).toHaveAttribute("data-open", "false");
        await expect(page.getByRole("tooltip")).toHaveCount(0);
        await shot(page, testInfo, `${view}-just-switched`);
      });
    }

    test("New task at rest", async ({ page }, testInfo) => {
      await page.goto(`${fixture("landing-draft-surface-cap")}?theme=dark`);
      await expect(page.locator(EYE)).toBeVisible();
      await shot(page, testInfo, "new-task-rest");
    });
  });
}
