import { expect, test, type Locator, type Page } from "@playwright/test";

import { fixture, nextFrames } from "./support/fixtures.ts";

// The view eye in the real ChatTile composer footer row
// (`src/__tests__/browser/courier-old-chat-eye.tsx`). Hovering or focusing
// the eye never moves or re-truncates the host picker or Add folder on its
// left: where the row has room the eye opens into the free space beside them;
// where it does not, the eye stays an icon and shows a tooltip instead. After
// a click with the pointer away, neither the words nor a tooltip stay up.

const EYE = '[data-testid="courier-detailed-view-toggle"]';
const WORDS = '[data-testid="courier-detailed-view-words"]';
const HOST_SLOT = '[data-testid="host-workspace-selector-host-slot"]';
const LONG_HOST =
  "build-runner-07.region-a.cluster-04.compute.example.internal";

interface Rect {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

interface LeftRects {
  readonly host: Rect;
  readonly addFolder: Rect;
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

function addFolderButton(page: Page): Locator {
  return page.getByRole("button", { name: "Add folder" });
}

async function openChat(
  page: Page,
  options: { readonly theme: "light" | "dark"; readonly width: number | null },
): Promise<void> {
  const params = new URLSearchParams({
    history: "folded",
    folders: "0",
    host: LONG_HOST,
  });
  if (options.theme === "dark") params.set("theme", "dark");
  if (options.width !== null) params.set("w", String(options.width));
  await page.goto(`${fixture("courier-old-chat-eye")}?${params.toString()}`);
  await expect(page.getByTestId("chat-tile")).toBeVisible();
  await expect(page.locator(EYE)).toBeVisible();
  await expect(page.locator(HOST_SLOT)).toBeVisible();
  await expect(addFolderButton(page)).toBeVisible();
  await nextFrames(page, 6);
}

async function leftGroupRects(page: Page): Promise<LeftRects> {
  return {
    host: await box(page.locator(HOST_SLOT)),
    addFolder: await box(addFolderButton(page)),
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
  expectRectEqual(after.addFolder, before.addFolder, "Add folder");
}

async function expectWordsSettled(page: Page, open: boolean): Promise<void> {
  await expect(page.locator(EYE)).toHaveAttribute(
    "data-open",
    open ? "true" : "false",
  );
  await expect
    .poll(async () => (await box(page.locator(WORDS))).width > 1, {
      timeout: 3_000,
    })
    .toBe(open);
  await nextFrames(page, 20);
}

for (const theme of ["light", "dark"] as const) {
  test.describe(`${theme} theme`, () => {
    test.use({ colorScheme: theme });

    test("wide row: hovering the eye opens its words with no tooltip and never moves the left group", async ({
      page,
    }, testInfo) => {
      await openChat(page, { theme, width: null });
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

    test("narrow row: hovering the eye shows a tooltip instead of opening and leaves the left group unchanged", async ({
      page,
    }, testInfo) => {
      await openChat(page, { theme, width: 360 });
      const eye = page.locator(EYE);
      await page.mouse.move(2, 2);
      await expectWordsSettled(page, false);
      const atRest = await leftGroupRects(page);

      await eye.hover();
      await expect(page.getByRole("tooltip")).toHaveText("Focused view");
      await expectWordsSettled(page, false);
      expectLeftGroupUnchanged(atRest, await leftGroupRects(page));
      await page.screenshot({
        path: testInfo.outputPath(`narrow-hover-tooltip-${theme}.png`),
      });
    });
  });
}

test("wide row: keyboard focus opens the words with no tooltip and leaves the left group unchanged", async ({
  page,
}) => {
  await openChat(page, { theme: "light", width: null });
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

test("narrow row: keyboard focus shows the tooltip with data-open false and leaves the left group unchanged", async ({
  page,
}) => {
  await openChat(page, { theme: "light", width: 360 });
  const eye = page.locator(EYE);
  await page.mouse.move(2, 2);
  await expectWordsSettled(page, false);
  const atRest = await leftGroupRects(page);

  await eye.focus();
  await page.keyboard.press("Space");

  await expect(eye).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByRole("tooltip")).toHaveText("Detailed view");
  await expectWordsSettled(page, false);
  expectLeftGroupUnchanged(atRest, await leftGroupRects(page));
});

test("after a click that switches the view and the pointer leaves, no words or tooltip remain", async ({
  page,
}) => {
  await openChat(page, { theme: "light", width: null });
  const eye = page.locator(EYE);

  await eye.click();
  await page.mouse.move(2, 2);

  await expect(eye).toHaveAttribute("aria-pressed", "true");
  await expect(eye).toHaveAttribute("data-open", "false", { timeout: 500 });
  await expectWordsSettled(page, false);
  await expect(page.getByRole("tooltip")).toHaveCount(0);
});
