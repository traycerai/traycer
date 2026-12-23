import { expect, test, type Locator, type Page } from "@playwright/test";

import { fixture, nextFrames } from "./support/fixtures.ts";

// The view eye inside a `ViewEyeSlot` (the New task composer's footer row,
// `src/__tests__/browser/courier-detailed-view-eye.tsx`). Hovering or focusing
// the eye never moves or re-truncates the controls on its left: where the slot
// has room the eye opens into the free space beside them; where it does not,
// the words are omitted and the eye uses a tooltip instead. Escape dismisses
// the narrow-slot tooltip, and LTR/RTL keep a gap between the icon and words.

const EYE = '[data-testid="courier-detailed-view-toggle"]';
const WORDS = '[data-testid="courier-detailed-view-words"]';
const HOST_SLOT = '[data-testid="eye-host-slot"]';
const FOLDER_SLOT = '[data-testid="eye-folder-slot"]';

interface Rect {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

interface LeftRects {
  readonly host: Rect;
  readonly folder: Rect;
}

test.use({
  viewport: { width: 1280, height: 800 },
  deviceScaleFactor: 1,
});

async function box(target: Locator): Promise<Rect> {
  const found = await target.boundingBox();
  if (found === null) throw new Error("the element has no box");
  return found;
}

async function wordsWidth(page: Page): Promise<number> {
  const words = page.locator(WORDS);
  if ((await words.count()) === 0) return 0;
  return (await box(words)).width;
}

async function openRow(
  page: Page,
  options: { readonly theme: "light" | "dark"; readonly width: number | null },
): Promise<void> {
  const params = new URLSearchParams();
  if (options.theme === "dark") params.set("theme", "dark");
  if (options.width !== null) params.set("w", String(options.width));
  const query = params.toString();
  await page.goto(
    `${fixture("courier-detailed-view-eye")}${query === "" ? "" : `?${query}`}`,
  );
  await expect(page.locator(EYE)).toBeVisible();
  await expect(page.locator(HOST_SLOT)).toBeVisible();
  await expect(page.locator(FOLDER_SLOT)).toBeVisible();
  await nextFrames(page, 6);
}

async function leftGroupRects(page: Page): Promise<LeftRects> {
  return {
    host: await box(page.locator(HOST_SLOT)),
    folder: await box(page.locator(FOLDER_SLOT)),
  };
}

function expectRectEqual(actual: Rect, expected: Rect, label: string): void {
  expect(Math.abs(actual.x - expected.x), `${label}.x`).toBeLessThanOrEqual(
    0.5,
  );
  expect(Math.abs(actual.y - expected.y), `${label}.y`).toBeLessThanOrEqual(
    0.5,
  );
  expect(
    Math.abs(actual.width - expected.width),
    `${label}.width`,
  ).toBeLessThanOrEqual(0.5);
  expect(
    Math.abs(actual.height - expected.height),
    `${label}.height`,
  ).toBeLessThanOrEqual(0.5);
}

function expectLeftGroupUnchanged(before: LeftRects, after: LeftRects): void {
  expectRectEqual(after.host, before.host, "host slot");
  expectRectEqual(after.folder, before.folder, "folder slot");
}

async function expectWordsSettled(page: Page, open: boolean): Promise<void> {
  await expect
    .poll(async () => (await wordsWidth(page)) > 1, {
      timeout: 3_000,
    })
    .toBe(open);
  await nextFrames(page, 20);
}

for (const theme of ["light", "dark"] as const) {
  test.describe(`${theme} theme`, () => {
    test.use({ colorScheme: theme });

    test("wide slot: hovering the eye opens its words with no tooltip and never moves the left group", async ({
      page,
    }, testInfo) => {
      await openRow(page, { theme, width: null });
      const eye = page.locator(EYE);
      await page.mouse.move(2, 2);
      await expectWordsSettled(page, false);
      const atRest = await leftGroupRects(page);
      await page.screenshot({
        path: testInfo.outputPath(`wide-rest-${theme}.png`),
      });

      await eye.hover();
      await expectWordsSettled(page, true);
      await expect(page.locator(WORDS)).toHaveText("Focused view");
      await expect(page.getByRole("tooltip")).toHaveCount(0);
      expectLeftGroupUnchanged(atRest, await leftGroupRects(page));
      await page.screenshot({
        path: testInfo.outputPath(`wide-hover-${theme}.png`),
      });
    });

    test("narrow slot: hovering the eye shows a tooltip with no words element and leaves the left group unchanged", async ({
      page,
    }, testInfo) => {
      await openRow(page, { theme, width: 320 });
      const eye = page.locator(EYE);
      await page.mouse.move(2, 2);
      await expect(page.locator(WORDS)).toHaveCount(0);
      const atRest = await leftGroupRects(page);

      await eye.hover();
      await expect(page.getByRole("tooltip")).toHaveText("Focused view");
      await expect(page.locator(WORDS)).toHaveCount(0);
      expectLeftGroupUnchanged(atRest, await leftGroupRects(page));
      await page.screenshot({
        path: testInfo.outputPath(`narrow-hover-tooltip-${theme}.png`),
      });
    });
  });
}

test("wide slot: keyboard focus opens the words with no tooltip and leaves the left group unchanged", async ({
  page,
}) => {
  await openRow(page, { theme: "light", width: null });
  const eye = page.locator(EYE);
  await page.mouse.move(2, 2);
  await expectWordsSettled(page, false);
  const atRest = await leftGroupRects(page);

  await eye.focus();
  await page.keyboard.press("Space");

  await expect(eye).toHaveAttribute("aria-pressed", "true");
  await expectWordsSettled(page, true);
  await expect(page.locator(WORDS)).toHaveText("Detailed view");
  await expect(page.getByRole("tooltip")).toHaveCount(0);
  expectLeftGroupUnchanged(atRest, await leftGroupRects(page));
});

test("narrow slot: Escape hides the hover tooltip until the pointer leaves and returns", async ({
  page,
}) => {
  await openRow(page, { theme: "light", width: 320 });
  const eye = page.locator(EYE);

  await eye.hover();
  await expect(page.getByRole("tooltip")).toHaveText("Focused view");

  await page.keyboard.press("Escape");
  await expect(page.getByRole("tooltip")).toHaveCount(0, { timeout: 1_000 });
  await nextFrames(page, 12);
  await expect(page.getByRole("tooltip")).toHaveCount(0);

  await page.mouse.move(2, 2);
  await nextFrames(page, 4);
  await eye.hover();
  await expect(page.getByRole("tooltip")).toHaveText("Focused view");
});

test("narrow slot: Escape hides the focus tooltip while keeping focus, and re-focusing restores it", async ({
  page,
}) => {
  await openRow(page, { theme: "light", width: 320 });
  const eye = page.locator(EYE);
  await page.mouse.move(2, 2);

  await eye.focus();
  await expect(page.getByRole("tooltip")).toHaveText("Focused view");

  await page.keyboard.press("Escape");
  await expect(page.getByRole("tooltip")).toHaveCount(0, { timeout: 1_000 });
  await expect(eye).toBeFocused();

  await page.keyboard.press("Tab");
  await expect(eye).not.toBeFocused();
  await page.keyboard.press("Shift+Tab");
  await expect(eye).toBeFocused();
  await expect(page.getByRole("tooltip")).toHaveText("Focused view");
});

for (const dir of ["ltr", "rtl"] as const) {
  test(`wide slot (${dir}): keeps at least a 3 px gap between the eye icon and its words`, async ({
    page,
  }) => {
    await openRow(page, { theme: "light", width: null });
    await page.evaluate((direction) => {
      document.documentElement.dir = direction;
    }, dir);
    await nextFrames(page, 4);

    const eye = page.locator(EYE);
    await eye.hover();
    await expectWordsSettled(page, true);

    const gap = await eye.evaluate(
      (node, options) => {
        const svg = node.querySelector("svg");
        const label = node.querySelector(`${options.words} > span > span`);
        if (svg === null || label === null) {
          throw new Error("missing eye svg or inner words span");
        }
        const svgRect = svg.getBoundingClientRect();
        const range = document.createRange();
        range.selectNodeContents(label);
        const textRect = range.getBoundingClientRect();
        return options.dir === "rtl"
          ? svgRect.left - textRect.right
          : textRect.left - svgRect.right;
      },
      { words: WORDS, dir },
    );
    expect(gap).toBeGreaterThanOrEqual(3);
  });
}

test("switching views keeps the resting eye box fixed in narrow and roomy slots", async ({
  page,
}) => {
  // No opening or closing of the words to catch midway: each box is measured
  // once the words are shut.
  await page.emulateMedia({ reducedMotion: "reduce" });
  for (const width of [320, null] as const) {
    await openRow(page, { theme: "light", width });
    const eye = page.locator(EYE);
    await page.mouse.move(2, 2);
    await eye.evaluate((element) => element.blur());
    await expect(eye).toHaveAttribute("aria-pressed", "false");
    await expect.poll(() => wordsWidth(page)).toBeLessThan(1);
    const focused = await box(eye);

    await eye.click();
    await expect(eye).toHaveAttribute("aria-pressed", "true");
    await page.mouse.move(2, 2);
    await eye.evaluate((element) => element.blur());
    await expect.poll(() => wordsWidth(page)).toBeLessThan(1);
    const detailed = await box(eye);

    expect(detailed.width).toBeCloseTo(focused.width, 0);
    expect(detailed.height).toBeCloseTo(focused.height, 0);
    expect(detailed.x).toBeCloseTo(focused.x, 0);
    expect(detailed.x + detailed.width).toBeCloseTo(
      focused.x + focused.width,
      0,
    );
  }
});
