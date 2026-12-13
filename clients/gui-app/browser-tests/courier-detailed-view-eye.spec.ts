import { expect, test, type Locator, type Page } from "@playwright/test";

import { fixture, nextFrames } from "./support/fixtures.ts";

// The view eye in the composer's footer row
// (`src/__tests__/browser/courier-detailed-view-eye.tsx`). It opens to the
// left to its words: the context ring beside it and its own right edge stay
// where they were, at rest, hovered and just after a press, at 1280, in a
// 320px-wide tile and on a phone at 390 and 360.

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

async function expectSettled(page: Page, open: boolean): Promise<void> {
  await expect(page.locator(EYE)).toHaveAttribute(
    "data-open",
    open ? "true" : "false",
  );
  // The 150 ms opening is over once the words stop changing width.
  await expect
    .poll(async () => (await box(page.locator(WORDS))).width > 1, {
      timeout: 3_000,
    })
    .toBe(open);
  await nextFrames(page, 20);
}

function check(label: string, query: string, touch: boolean): void {
  test(`${label}: the ring and the eye's right edge stay put as it opens`, async ({
    page,
  }) => {
    await open(page, query);
    const eye = page.locator(EYE);
    const rest = await anchors(page);
    const restWidth = (await box(eye)).width;
    await expect(eye).toHaveAttribute("data-open", "false");
    expect((await box(page.locator(WORDS))).width).toBeLessThan(1);

    if (touch) {
      await eye.tap();
    } else {
      await eye.hover();
    }
    await expectSettled(page, true);
    const opened = await anchors(page);
    expect((await box(eye)).width).toBeGreaterThan(restWidth + 20);
    expect(opened.ring).toBeCloseTo(rest.ring, 0);
    expect(opened.eyeRight).toBeCloseTo(rest.eyeRight, 0);
    // It grows into the pickers' room, to the left, and stays in the row.
    expect((await box(eye)).x).toBeLessThan(rest.eyeRight - restWidth);
    expect(opened.eyeRight).toBeLessThanOrEqual(opened.ring + 0.5);
  });
}

test.describe("desktop 1280", () => {
  test.use({ viewport: { width: 1280, height: 800 } });
  check("in the wide row", "", false);
  check("in a 320px tile", "?w=320", false);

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

  test("shows its words after a press, then goes back to the icon", async ({
    page,
  }) => {
    await open(page, "");
    const rest = await anchors(page);

    await page.locator(EYE).click();
    await page.mouse.move(5, 5);
    await expectSettled(page, true);
    expect(await anchors(page)).toEqual({
      ring: expect.closeTo(rest.ring, 0),
      eyeRight: expect.closeTo(rest.eyeRight, 0),
    });

    await expect(page.locator(EYE)).toHaveAttribute("data-open", "false", {
      timeout: 4_000,
    });
  });

  test("a key pressed on an eye the mouse focused shows its words while it keeps the focus", async ({
    page,
  }) => {
    await open(page, "");
    const eye = page.locator(EYE);

    await eye.click();
    await page.mouse.move(5, 5);
    // The two seconds after the press are over: nothing holds the words.
    await expectSettled(page, false);
    await expect(eye).toBeFocused();
    expect(await eye.evaluate((node) => node.matches(":focus-visible"))).toBe(
      false,
    );

    await page.keyboard.press("Space");

    await expect(eye).toBeFocused();
    await expectSettled(page, true);
    // Past the two seconds of this press too, the focus keeps the words.
    await page.waitForTimeout(2_500);
    await expect(eye).toHaveAttribute("data-open", "true");
    await expect(eye).toBeFocused();
  });

  test("with reduced motion it opens with no transition", async ({ page }) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    await open(page, "");

    await page.locator(EYE).hover();

    await expect(page.locator(EYE)).toHaveAttribute("data-open", "true");
    await expect(page.locator(WORDS)).toHaveCSS("transition-duration", "0s");
    expect((await box(page.locator(WORDS))).width).toBeGreaterThan(20);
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
    check("on a tap", "", true);
  });
}
