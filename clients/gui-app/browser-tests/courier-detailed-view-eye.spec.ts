import { expect, test, type Locator, type Page } from "@playwright/test";

import { fixture, nextFrames } from "./support/fixtures.ts";

// The view eye in the New task composer's footer row
// (`src/__tests__/browser/courier-detailed-view-eye.tsx`). Where the row has
// room it opens to the left to its words on hover or keyboard focus, while
// the trailing stand-in beside it and its own right edge stay put. Where the
// row is too narrow (a 320px box) it stays an icon and shows a tooltip
// instead. On a touch screen a tap shows the new view's words (or tooltip in a
// narrow slot) for two seconds, then hides them.

const EYE = '[data-testid="courier-detailed-view-toggle"]';
const WORDS = '[data-testid="courier-detailed-view-words"]';
const RING = '[data-testid="eye-ring"]';

async function open(page: Page, query: string): Promise<void> {
  await page.goto(`${fixture("courier-detailed-view-eye")}${query}`);
  await expect(page.locator(EYE)).toBeVisible();
  await nextFrames(page, 4);
}

async function box(target: Locator) {
  const found = await target.boundingBox();
  if (found === null) throw new Error("the element has no box");
  return found;
}

/** The ring's left edge and the eye's right edge: what must not move. */
async function anchors(
  page: Page,
): Promise<{ ring: number; eyeRight: number }> {
  const ring = await box(page.locator(RING));
  const eye = await box(page.locator(EYE));
  return { ring: ring.x, eyeRight: eye.x + eye.width };
}

async function wordsWidth(page: Page): Promise<number> {
  const words = page.locator(WORDS);
  if ((await words.count()) === 0) return 0;
  return (await box(words)).width;
}

async function expectSettled(page: Page, open: boolean): Promise<void> {
  // The 150 ms opening is over once the words stop changing width.
  await expect
    .poll(async () => (await wordsWidth(page)) > 1, {
      timeout: 3_000,
    })
    .toBe(open);
  await nextFrames(page, 20);
}

test.describe("desktop 1280", () => {
  test.use({ viewport: { width: 1280, height: 800 } });

  test("in the wide row: the ring and the eye's right edge stay put as it opens", async ({
    page,
  }) => {
    await open(page, "");
    const eye = page.locator(EYE);
    const rest = await anchors(page);
    const restWidth = (await box(eye)).width;
    expect(await wordsWidth(page)).toBeLessThan(1);

    await eye.hover();
    await expectSettled(page, true);
    const opened = await anchors(page);
    expect((await box(eye)).width).toBeGreaterThan(restWidth + 20);
    expect(opened.ring).toBeCloseTo(rest.ring, 0);
    expect(opened.eyeRight).toBeCloseTo(rest.eyeRight, 0);
    // It grows into the slot's room, to the left, and stays in the row.
    expect((await box(eye)).x).toBeLessThan(rest.eyeRight - restWidth);
    expect(opened.eyeRight).toBeLessThanOrEqual(opened.ring + 0.5);
    await expect(page.getByRole("tooltip")).toHaveCount(0);
  });

  test("in a 320px tile: stays an icon with a tooltip, and the ring and eye right edge stay put", async ({
    page,
  }) => {
    await open(page, "?w=320");
    const eye = page.locator(EYE);
    const rest = await anchors(page);
    const restWidth = (await box(eye)).width;
    await expect(page.locator(WORDS)).toHaveCount(0);

    await eye.hover();
    await expect(page.getByRole("tooltip")).toHaveText("Focused view");
    await expect(page.locator(WORDS)).toHaveCount(0);
    const hovered = await anchors(page);
    expect((await box(eye)).width).toBeCloseTo(restWidth, 0);
    expect(hovered.ring).toBeCloseTo(rest.ring, 0);
    expect(hovered.eyeRight).toBeCloseTo(rest.eyeRight, 0);
  });

  test("opens with its words on hover and closes when the pointer leaves", async ({
    page,
  }) => {
    await open(page, "");
    const eye = page.locator(EYE);

    await eye.hover();
    await expectSettled(page, true);
    await expect(page.locator(WORDS)).toHaveText("Focused view");

    await page.mouse.move(5, 5);
    await expectSettled(page, false);
  });

  test("in Detailed view the words name Detailed view and the name leaves it", async ({
    page,
  }) => {
    await open(page, "?detailed=1");

    await page.locator(EYE).hover();
    await expectSettled(page, true);
    await expect(page.locator(WORDS)).toHaveText("Detailed view");
    await expect(page.locator(EYE)).toHaveAttribute(
      "aria-label",
      "Leave detailed view",
    );
  });

  test("shows no words a moment after a click once the pointer has left", async ({
    page,
  }) => {
    await open(page, "");
    const eye = page.locator(EYE);
    const rest = await anchors(page);

    await eye.click();
    await page.mouse.move(5, 5);
    await expect(eye).toHaveAttribute("aria-pressed", "true");
    await expect
      .poll(async () => (await wordsWidth(page)) < 1, { timeout: 500 })
      .toBe(true);
    await expectSettled(page, false);
    await expect(page.getByRole("tooltip")).toHaveCount(0);
    expect(await anchors(page)).toEqual({
      ring: expect.closeTo(rest.ring, 0),
      eyeRight: expect.closeTo(rest.eyeRight, 0),
    });
  });

  test("a key pressed on an eye the mouse focused shows its words while it keeps the focus", async ({
    page,
  }) => {
    await open(page, "");
    const eye = page.locator(EYE);

    await eye.click();
    await page.mouse.move(5, 5);
    await expectSettled(page, false);
    await expect(eye).toBeFocused();
    expect(await eye.evaluate((node) => node.matches(":focus-visible"))).toBe(
      false,
    );

    await page.keyboard.press("Space");

    await expect(eye).toBeFocused();
    await expectSettled(page, true);
    await expect(eye).toBeFocused();
  });

  test("with reduced motion it opens with no transition", async ({ page }) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    await open(page, "");

    await page.locator(EYE).hover();

    await expect(page.locator(WORDS)).toHaveCSS("transition-duration", "0s");
    await expect
      .poll(async () => (await box(page.locator(WORDS))).width)
      .toBeGreaterThan(20);
  });

  test("with motion on, the words have a transition", async ({ page }) => {
    await open(page, "");

    await expect(page.locator(WORDS)).not.toHaveCSS(
      "transition-duration",
      "0s",
    );
  });
});

for (const width of [390, 360] as const) {
  test.describe(`phone ${String(width)}`, () => {
    test.use({
      viewport: { width, height: 640 },
      isMobile: true,
      hasTouch: true,
      deviceScaleFactor: 1,
    });

    test("on a tap: switches the view, shows the new view's words or tooltip for two seconds, and keeps anchors put", async ({
      page,
    }) => {
      await page.clock.install();
      await open(page, "");
      const eye = page.locator(EYE);
      const rest = await anchors(page);
      const hasWords = (await page.locator(WORDS).count()) > 0;
      if (hasWords) {
        expect(await wordsWidth(page)).toBeLessThan(1);
      }

      await eye.tap();

      await expect(eye).toHaveAttribute("aria-pressed", "true");
      if (hasWords) {
        await expect
          .poll(async () => (await wordsWidth(page)) > 1, { timeout: 2_000 })
          .toBe(true);
        await expect(page.locator(WORDS)).toHaveText("Detailed view");
      } else {
        await expect(page.getByRole("tooltip")).toHaveText("Detailed view");
      }

      await page.clock.runFor(2_100);

      if (hasWords) {
        await expect
          .poll(async () => (await wordsWidth(page)) < 1, { timeout: 2_000 })
          .toBe(true);
      } else {
        await expect(page.getByRole("tooltip")).toHaveCount(0);
      }
      const after = await anchors(page);
      expect(after.ring).toBeCloseTo(rest.ring, 0);
      expect(after.eyeRight).toBeCloseTo(rest.eyeRight, 0);
    });
  });
}
