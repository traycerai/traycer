import { expect, test, type Page, type TestInfo } from "@playwright/test";

import { fixture, nextFrames } from "./support/fixtures.ts";

// Dark screenshots of the view eye across its layouts:
// - desktop 1280x800 wide (focused & detailed: rest, hover, just-switched, find-open)
// - desktop 1280x800 narrow w=360 (focused & detailed: rest, hover, just-switched, find-open)
// - phone 390x844 (focused & detailed: rest, tap-words)
// - phone 390x470 keyboard-up after focusing the composer (focused & detailed)
// - New task at rest (desktop 1280 and phone 390)
// The images are the run's output; nothing here asserts pixels.

declare global {
  interface Window {
    __eyeProbe?: {
      readonly ready: boolean;
      readonly hostRecordsSend: (text: string) => void;
      readonly chooseView: (detailed: boolean) => void;
      readonly beginLayoutSession: () => void;
      readonly endLayoutSession: () => void;
      readonly setTileHidden: (hidden: boolean) => void;
      readonly openFind: () => void;
      readonly closeFind: () => void;
    };
  }
}

const EYE = '[data-testid="courier-detailed-view-toggle"]';
const WORDS = '[data-testid="courier-detailed-view-words"]';
const CHAT_TILE = '[data-testid="chat-tile"]';
const FIND_BAR = '[data-testid="tile-find-bar"]';
const EDITOR = '[contenteditable="true"]';

async function wordsWidth(page: Page): Promise<number> {
  const words = page.locator(WORDS);
  if ((await words.count()) === 0) return 0;
  const found = await words.boundingBox();
  return found === null ? 0 : found.width;
}

async function shot(
  page: Page,
  testInfo: TestInfo,
  name: string,
): Promise<void> {
  // Let the 150 ms opening finish before the picture is taken.
  await nextFrames(page, 20);
  await page.screenshot({ path: testInfo.outputPath(`${name}.png`) });
}

async function openChat(page: Page, extra: string): Promise<void> {
  await page.goto(
    `${fixture("courier-old-chat-eye")}?history=folded&find=1&long=1&theme=dark${extra}`,
  );
  await expect(page.locator(CHAT_TILE)).toBeVisible();
  await page.waitForFunction(() => window.__eyeProbe?.ready === true);
  await expect(page.locator(EYE)).toBeVisible();
}

const DESKTOP_LAYOUTS: ReadonlyArray<{
  readonly name: string;
  readonly query: string;
}> = [
  { name: "desktop 1280", query: "" },
  { name: "desktop narrow 360", query: "&w=360" },
];

for (const layout of DESKTOP_LAYOUTS) {
  test.describe(layout.name, () => {
    test.use({
      colorScheme: "dark",
      deviceScaleFactor: 1,
      viewport: { width: 1280, height: 800 },
    });

    for (const detailed of [false, true]) {
      const view = detailed ? "detailed" : "focused";

      test(`bot chat in ${view} view: rest, hover, just switched, find open`, async ({
        page,
      }, testInfo) => {
        await openChat(page, layout.query);
        const eye = page.locator(EYE);
        if (detailed) {
          await page.evaluate(() => window.__eyeProbe?.chooseView(true));
          await expect(eye).toHaveAttribute("aria-pressed", "true");
        }
        await page.mouse.move(2, 2);
        await expect.poll(async () => (await wordsWidth(page)) < 1).toBe(true);
        await shot(page, testInfo, `${view}-rest`);

        await eye.hover();
        await expect.poll(async () => (await wordsWidth(page)) > 1).toBe(true);
        await shot(page, testInfo, `${view}-hover`);
        await page.mouse.move(2, 2);

        await eye.click();
        await page.mouse.move(2, 2);
        await expect.poll(async () => (await wordsWidth(page)) < 1).toBe(true);
        await expect(page.getByRole("tooltip")).toHaveCount(0);
        await shot(page, testInfo, `${view}-just-switched`);

        // Switch back to `view` and open the find bar.
        await page.evaluate(
          (isDetailed) => window.__eyeProbe?.chooseView(isDetailed),
          detailed,
        );
        await expect(eye).toHaveAttribute("aria-pressed", String(detailed));
        await page.evaluate(() => window.__eyeProbe?.openFind());
        await expect(page.locator(FIND_BAR)).toBeVisible();
        await shot(page, testInfo, `${view}-find-open`);
      });
    }
  });
}

test.describe("desktop 1280 New task", () => {
  test.use({
    colorScheme: "dark",
    deviceScaleFactor: 1,
    viewport: { width: 1280, height: 800 },
  });

  test("New task at rest", async ({ page }, testInfo) => {
    await page.goto(`${fixture("landing-draft-surface-cap")}?theme=dark`);
    await expect(page.locator(EYE)).toBeVisible();
    await shot(page, testInfo, "new-task-rest");
  });
});

test.describe("phone 390", () => {
  test.use({
    colorScheme: "dark",
    deviceScaleFactor: 1,
    viewport: { width: 390, height: 844 },
    isMobile: true,
    hasTouch: true,
  });

  for (const detailed of [false, true]) {
    const view = detailed ? "detailed" : "focused";

    test(`bot chat in ${view} view: rest and tap words`, async ({
      page,
    }, testInfo) => {
      await page.clock.install();
      await openChat(page, "");
      const eye = page.locator(EYE);
      if (detailed) {
        await page.evaluate(() => window.__eyeProbe?.chooseView(true));
        await expect(eye).toHaveAttribute("aria-pressed", "true");
      }
      await expect.poll(async () => (await wordsWidth(page)) < 1).toBe(true);
      await shot(page, testInfo, `${view}-rest`);

      await eye.tap();
      await expect(eye).toHaveAttribute("aria-pressed", String(!detailed));
      await expect.poll(async () => (await wordsWidth(page)) > 1).toBe(true);
      await shot(page, testInfo, `${view}-tap-words`);

      await page.clock.runFor(2_100);
      await expect.poll(async () => (await wordsWidth(page)) < 1).toBe(true);
    });
  }

  test("New task at rest", async ({ page }, testInfo) => {
    await page.goto(`${fixture("landing-draft-surface-cap")}?theme=dark`);
    await expect(page.locator(EYE)).toBeVisible();
    await shot(page, testInfo, "new-task-rest");
  });
});

test.describe("phone 390 keyboard up", () => {
  test.use({
    colorScheme: "dark",
    deviceScaleFactor: 1,
    viewport: { width: 390, height: 470 },
    isMobile: true,
    hasTouch: true,
  });

  for (const detailed of [false, true]) {
    const view = detailed ? "detailed" : "focused";

    test(`bot chat in ${view} view with composer focused`, async ({
      page,
    }, testInfo) => {
      await openChat(page, "");
      const eye = page.locator(EYE);
      if (detailed) {
        await page.evaluate(() => window.__eyeProbe?.chooseView(true));
        await expect(eye).toHaveAttribute("aria-pressed", "true");
      }
      await page.locator(EDITOR).first().click();
      await expect(page.locator(EDITOR).first()).toBeFocused();
      await shot(page, testInfo, `${view}-keyboard-up`);
    });
  }
});
