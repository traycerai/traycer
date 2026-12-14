import { expect, test, type Locator, type Page } from "@playwright/test";

import { fixture, nextFrames } from "./support/fixtures.ts";

// The chat view eye floating at the top right of the conversation
// (`src/__tests__/browser/courier-old-chat-eye.tsx?history=folded&find=1&long=1`).
// Across wide desktop, narrow desktop (w=360) and phone (390x844), in both
// views:
// - sits in the chat pane's top right corner (within ~40 px of the
//   conversation's top, right edge inside the pane);
// - does not intersect the minimap rail where drawn, nor the composer;
// - steps below the tile's open find bar without intersecting it, and returns
//   when the bar closes;
// - keeps the same button element focused across a keyboard switch;
// - on a phone, a tap reveals the new view's words and hides them after 2 s.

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

const FLOATING = '[data-testid="courier-floating-eye"]';
const EYE = '[data-testid="courier-detailed-view-toggle"]';
const WORDS = '[data-testid="courier-detailed-view-words"]';
const FIND_BAR = '[data-testid="tile-find-bar"]';
const MINIMAP_GROUP = '[data-testid="chat-turn-minimap"] [role="group"]';
const COMPOSER = "[data-composer-shell]";
const PANE = "[data-chat-pane]";
const TRANSCRIPT = "[data-chat-transcript]";

interface Box {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

async function box(target: Locator): Promise<Box> {
  const found = await target.boundingBox();
  if (found === null) throw new Error("the element has no box");
  return found;
}

function intersects(a: Box, b: Box): boolean {
  return (
    a.x < b.x + b.width - 0.5 &&
    a.x + a.width > b.x + 0.5 &&
    a.y < b.y + b.height - 0.5 &&
    a.y + a.height > b.y + 0.5
  );
}

async function wordsWidth(page: Page): Promise<number> {
  const words = page.locator(WORDS);
  if ((await words.count()) === 0) return 0;
  return (await box(words)).width;
}

async function openScrollingChat(
  page: Page,
  options: { readonly width: number | null; readonly detailed: boolean },
): Promise<void> {
  const params = new URLSearchParams({
    history: "folded",
    find: "1",
    long: "1",
  });
  if (options.width !== null) params.set("w", String(options.width));
  await page.goto(`${fixture("courier-old-chat-eye")}?${params.toString()}`);
  await expect(page.getByTestId("chat-tile")).toBeVisible();
  await page.waitForFunction(() => window.__eyeProbe?.ready === true);
  await expect(page.locator(EYE)).toBeVisible();
  if (options.detailed) {
    await page.evaluate(() => window.__eyeProbe?.chooseView(true));
    await expect(page.locator(EYE)).toHaveAttribute("aria-pressed", "true");
  }
  await nextFrames(page, 6);
}

interface LayoutCase {
  readonly name: string;
  readonly viewport: { readonly width: number; readonly height: number };
  readonly tileWidth: number | null;
  readonly phone: boolean;
}

const LAYOUTS: ReadonlyArray<LayoutCase> = [
  {
    name: "desktop 1280 wide",
    viewport: { width: 1280, height: 800 },
    tileWidth: null,
    phone: false,
  },
  {
    name: "desktop 1280 narrow (w=360)",
    viewport: { width: 1280, height: 800 },
    tileWidth: 360,
    phone: false,
  },
  {
    name: "phone 390",
    viewport: { width: 390, height: 844 },
    tileWidth: null,
    phone: true,
  },
];

for (const layout of LAYOUTS) {
  test.describe(layout.name, () => {
    test.use({
      viewport: layout.viewport,
      deviceScaleFactor: 1,
      isMobile: layout.phone,
      hasTouch: layout.phone,
    });

    for (const detailed of [false, true]) {
      const view = detailed ? "detailed" : "focused";

      test(`${view}: sits in the pane's top right corner, clear of the minimap rail and composer`, async ({
        page,
      }) => {
        await openScrollingChat(page, { width: layout.tileWidth, detailed });

        await expect(page.locator(EYE)).toHaveCount(1);
        await expect(page.locator(FLOATING).locator(EYE)).toHaveCount(1);

        const eyeBox = await box(page.locator(EYE));
        const paneBox = await box(page.locator(PANE).first());
        const transcriptBox = await box(page.locator(TRANSCRIPT).first());
        const composerBox = await box(page.locator(COMPOSER).first());

        expect(eyeBox.y).toBeGreaterThanOrEqual(transcriptBox.y - 1);
        expect(eyeBox.y).toBeLessThanOrEqual(transcriptBox.y + 40);
        expect(eyeBox.x + eyeBox.width).toBeLessThanOrEqual(
          paneBox.x + paneBox.width + 1,
        );
        expect(eyeBox.x).toBeGreaterThanOrEqual(paneBox.x + paneBox.width / 2);

        expect(intersects(eyeBox, composerBox)).toBe(false);

        const minimap = page.locator(MINIMAP_GROUP);
        if ((await minimap.count()) > 0 && (await minimap.isVisible())) {
          expect(intersects(eyeBox, await box(minimap))).toBe(false);
        }
      });

      test(`${view}: steps below the open find bar without intersecting it and returns on close`, async ({
        page,
      }) => {
        await openScrollingChat(page, { width: layout.tileWidth, detailed });

        const eye = page.locator(EYE);
        const restTop = (await box(eye)).y;

        await page.evaluate(() => window.__eyeProbe?.openFind());
        const findBar = page.locator(FIND_BAR);
        await expect(findBar).toBeVisible();

        await expect
          .poll(async () => {
            const currentEye = await box(eye);
            const bar = await box(findBar);
            return currentEye.y >= bar.y + bar.height - 1;
          })
          .toBe(true);

        const belowBarEye = await box(eye);
        const barBox = await box(findBar);
        expect(intersects(belowBarEye, barBox)).toBe(false);
        expect(belowBarEye.y).toBeGreaterThanOrEqual(
          barBox.y + barBox.height - 1,
        );

        await page.evaluate(() => window.__eyeProbe?.closeFind());
        await expect(findBar).toHaveCount(0);

        await expect
          .poll(async () => Math.abs((await box(eye)).y - restTop))
          .toBeLessThanOrEqual(1);
      });

      test(`${view}: keyboard Enter switches the view and keeps focus on the same eye element`, async ({
        page,
      }) => {
        await openScrollingChat(page, { width: layout.tileWidth, detailed });

        const eye = page.locator(EYE);
        await eye.focus();
        const beforeHandle = await eye.elementHandle();
        if (beforeHandle === null) throw new Error("missing eye handle");

        await page.keyboard.press("Enter");
        await expect(eye).toHaveAttribute("aria-pressed", String(!detailed));

        const stillSameFocused = await page.evaluate(
          (el) => document.activeElement === el && el.isConnected,
          beforeHandle,
        );
        expect(stillSameFocused).toBe(true);

        await page.keyboard.press("Enter");
        await expect(eye).toHaveAttribute("aria-pressed", String(detailed));

        const stillSameBack = await page.evaluate(
          (el) => document.activeElement === el && el.isConnected,
          beforeHandle,
        );
        expect(stillSameBack).toBe(true);
      });
    }
  });
}

test.describe("phone 390 tap words", () => {
  test.use({
    viewport: { width: 390, height: 844 },
    deviceScaleFactor: 1,
    isMobile: true,
    hasTouch: true,
  });

  test("tapping the eye reveals the new view's words and hides them after two seconds", async ({
    page,
  }) => {
    await page.clock.install();
    await openScrollingChat(page, { width: null, detailed: false });

    const eye = page.locator(EYE);
    expect(await wordsWidth(page)).toBeLessThan(1);

    await eye.tap();
    await expect(eye).toHaveAttribute("aria-pressed", "true");
    await expect
      .poll(async () => (await wordsWidth(page)) > 1, { timeout: 2_000 })
      .toBe(true);
    await expect(page.locator(WORDS)).toHaveText("Detailed view");

    await page.clock.runFor(2_100);
    await expect
      .poll(async () => (await wordsWidth(page)) < 1, { timeout: 2_000 })
      .toBe(true);

    await eye.tap();
    await expect(eye).toHaveAttribute("aria-pressed", "false");
    await expect
      .poll(async () => (await wordsWidth(page)) > 1, { timeout: 2_000 })
      .toBe(true);
    await expect(page.locator(WORDS)).toHaveText("Focused view");

    await page.clock.runFor(2_100);
    await expect
      .poll(async () => (await wordsWidth(page)) < 1, { timeout: 2_000 })
      .toBe(true);
  });
});
