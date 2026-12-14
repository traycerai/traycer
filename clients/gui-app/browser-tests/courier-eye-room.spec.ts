import { expect, test, type Locator, type Page } from "@playwright/test";

import { fixture, nextFrames } from "./support/fixtures.ts";

// The view eye in the real ChatTile composer footer row
// (`src/__tests__/browser/courier-old-chat-eye.tsx`). Hovering or focusing
// the eye never moves or re-truncates the host picker or Add folder on its
// left: where the row has room the eye opens into the free space beside them;
// where it does not, the words are omitted and the eye uses a tooltip instead.
// After a click with the pointer away, neither the words nor a tooltip stay up.

declare global {
  interface Window {
    __eyeProbe?: {
      readonly ready: boolean;
      readonly hostRecordsSend: (text: string) => void;
      readonly chooseView: (detailed: boolean) => void;
      readonly beginLayoutSession: () => void;
      readonly endLayoutSession: () => void;
      readonly setTileHidden: (hidden: boolean) => void;
    };
  }
}

const EYE = '[data-testid="courier-detailed-view-toggle"]';
const WORDS = '[data-testid="courier-detailed-view-words"]';
const HOST_SLOT = '[data-testid="host-workspace-selector-host-slot"]';
const FOLDER_TRIGGER = '[data-testid="workspace-summary-trigger"]';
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

async function wordsWidth(page: Page): Promise<number> {
  const words = page.locator(WORDS);
  if ((await words.count()) === 0) return 0;
  return (await box(words)).width;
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

    test("narrow row: hovering the eye shows a tooltip with no words element and leaves the left group unchanged", async ({
      page,
    }, testInfo) => {
      await openChat(page, { theme, width: 360 });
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

test("narrow row: keyboard focus shows the tooltip with no words element and leaves the left group unchanged", async ({
  page,
}) => {
  await openChat(page, { theme: "light", width: 360 });
  const eye = page.locator(EYE);
  await page.mouse.move(2, 2);
  await expect(page.locator(WORDS)).toHaveCount(0);
  const atRest = await leftGroupRects(page);

  await eye.focus();

  await expect(page.getByRole("tooltip")).toHaveText("Focused view");
  await expect(page.locator(WORDS)).toHaveCount(0);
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
  await expect
    .poll(async () => (await wordsWidth(page)) < 1, { timeout: 500 })
    .toBe(true);
  await expectWordsSettled(page, false);
  await expect(page.getByRole("tooltip")).toHaveCount(0);
});

async function openAttachedFolderChat(
  page: Page,
  options: {
    readonly width: number | null;
    readonly thread: boolean;
    readonly sampleScene: boolean;
  },
): Promise<void> {
  const params = new URLSearchParams({
    history: "folded",
    host: LONG_HOST,
  });
  if (options.width !== null) params.set("w", String(options.width));
  if (options.thread) params.set("thread", "1");
  if (options.sampleScene) params.set("sampleScene", "1");
  await page.goto(`${fixture("courier-old-chat-eye")}?${params.toString()}`);
  await expect(page.getByTestId("chat-tile")).toBeVisible();
  await page.waitForFunction(() => window.__eyeProbe?.ready === true);
  await expect(page.locator(EYE)).toBeVisible();
  await expect(page.locator(HOST_SLOT)).toBeVisible();
  await expect(page.locator(FOLDER_TRIGGER)).toBeVisible();
  await nextFrames(page, 6);
}

for (const width of [360, 390] as const) {
  for (const thread of [false, true] as const) {
    const kind = thread ? "thread" : "bot";
    test(`attached folder (${kind}, w=${String(width)}): eye does not overlap folder and centre click toggles`, async ({
      page,
    }) => {
      await openAttachedFolderChat(page, {
        width,
        thread,
        sampleScene: false,
      });
      const eye = page.locator(EYE);
      const folderBox = await box(page.locator(FOLDER_TRIGGER));
      const eyeBox = await box(eye);

      expect(eyeBox.x).toBeGreaterThanOrEqual(
        folderBox.x + folderBox.width - 0.5,
      );

      const cx = eyeBox.x + eyeBox.width / 2;
      const cy = eyeBox.y + eyeBox.height / 2;
      const hitInsideEye = await eye.evaluate(
        (node, point) => {
          const hit = document.elementFromPoint(point.x, point.y);
          return hit !== null && (hit === node || node.contains(hit));
        },
        { x: cx, y: cy },
      );
      expect(hitInsideEye).toBe(true);

      await page.mouse.click(cx, cy);
      await expect(eye).toHaveAttribute("aria-pressed", "true");
    });
  }
}

test.describe("phone 390 with attached folder", () => {
  test.use({
    viewport: { width: 390, height: 844 },
    isMobile: true,
    hasTouch: true,
    deviceScaleFactor: 1,
  });

  test("eye does not overlap folder and tapping its centre flips the view", async ({
    page,
  }) => {
    await openAttachedFolderChat(page, {
      width: null,
      thread: false,
      sampleScene: false,
    });
    const eye = page.locator(EYE);
    const folderBox = await box(page.locator(FOLDER_TRIGGER));
    const eyeBox = await box(eye);

    expect(eyeBox.x).toBeGreaterThanOrEqual(
      folderBox.x + folderBox.width - 0.5,
    );

    await page.touchscreen.tap(
      eyeBox.x + eyeBox.width / 2,
      eyeBox.y + eyeBox.height / 2,
    );
    await expect(eye).toHaveAttribute("aria-pressed", "true");
  });
});

test("narrow row: Escape hides the hover tooltip until the pointer leaves and returns", async ({
  page,
}) => {
  await openChat(page, { theme: "light", width: 360 });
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

test("narrow row: Escape hides the focus tooltip while keeping focus, and re-focusing restores it", async ({
  page,
}) => {
  await openChat(page, { theme: "light", width: 360 });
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
  test(`wide row (${dir}): keeps at least a 3 px gap between the eye icon and its words`, async ({
    page,
  }) => {
    await openChat(page, { theme: "light", width: null });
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

async function runHiddenLayoutSession(page: Page): Promise<void> {
  await page.evaluate(() => window.__eyeProbe?.setTileHidden(true));
  await nextFrames(page, 3);
  await page.evaluate(() => window.__eyeProbe?.beginLayoutSession());
  await nextFrames(page, 3);
  await page.evaluate(() => window.__eyeProbe?.endLayoutSession());
  await nextFrames(page, 3);
  await page.evaluate(() => window.__eyeProbe?.setTileHidden(false));
  await expect(page.locator(EYE)).toBeVisible();
  await expect(page.locator(FOLDER_TRIGGER)).toBeVisible();
  await nextFrames(page, 6);
}

test("after a layout-editor session on a hidden narrow tile (w=450), hovering stays inside its slot and clicking toggles", async ({
  page,
}) => {
  await openAttachedFolderChat(page, {
    width: 450,
    thread: false,
    sampleScene: true,
  });
  await runHiddenLayoutSession(page);

  const eye = page.locator(EYE);
  await eye.hover();
  await nextFrames(page, 20);

  const folderBox = await box(page.locator(FOLDER_TRIGGER));
  const eyeBox = await box(eye);
  expect(eyeBox.x).toBeGreaterThanOrEqual(folderBox.x + folderBox.width - 0.5);
  const slotLeft = await eye.evaluate((node) => {
    const slot = node.parentElement?.parentElement;
    if (slot === null || slot === undefined) throw new Error("no slot");
    return slot.getBoundingClientRect().left;
  });
  expect(eyeBox.x).toBeGreaterThanOrEqual(slotLeft - 0.5);
  await expect(page.locator(WORDS)).toHaveCount(0);

  await page.mouse.click(
    eyeBox.x + eyeBox.width / 2,
    eyeBox.y + eyeBox.height / 2,
  );
  await expect(eye).toHaveAttribute("aria-pressed", "true");
});

test("after a layout-editor session on a hidden wide tile (w=960), hovering opens the words within the slot", async ({
  page,
}) => {
  await openAttachedFolderChat(page, {
    width: 960,
    thread: false,
    sampleScene: true,
  });
  await runHiddenLayoutSession(page);

  const eye = page.locator(EYE);
  await eye.hover();
  await expectWordsSettled(page, true);
  await expect(page.locator(WORDS)).toHaveText("Focused view");
  await expect(page.getByRole("tooltip")).toHaveCount(0);

  const folderBox = await box(page.locator(FOLDER_TRIGGER));
  const eyeBox = await box(eye);
  expect(eyeBox.x).toBeGreaterThanOrEqual(folderBox.x + folderBox.width - 0.5);
  const slotLeft = await eye.evaluate((node) => {
    const slot = node.parentElement?.parentElement;
    if (slot === null || slot === undefined) throw new Error("no slot");
    return slot.getBoundingClientRect().left;
  });
  expect(eyeBox.x).toBeGreaterThanOrEqual(slotLeft - 0.5);
});
