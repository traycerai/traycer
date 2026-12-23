import { expect, test, type Locator, type Page } from "@playwright/test";

import { fixture, nextFrames } from "./support/fixtures.ts";

// The row at the top of a task that says why some chats are read-only, on a
// phone. Its sentence used to be squeezed beside its buttons into a narrow
// column of four or five lines; now, with a button present, the sentence takes
// the whole width and the buttons share the line below. While a phone's
// keyboard is up the row is hidden, so the chat being typed in gets its
// height. From md up the layout is as it was: sentence and buttons on one
// line. The fixture is the real `ChatMigrationRow` over a fake status lane;
// "could-not-finish" is the state with Try again and Report.

declare global {
  interface Window {
    __chatMigrationRowProbe?: {
      readonly ready: true;
      readonly show: (
        state: "waiting" | "could-not-finish" | "leftovers",
      ) => Promise<void>;
      readonly setTheme: (mode: "light" | "dark") => void;
      readonly canvasClicks: () => number;
    };
  }
}

const SHOTS_DIR = process.env.MOBILE_S1_SHOTS_DIR;
const SIDE = process.env.MOBILE_S1_SIDE ?? "after";
const ROW = '[data-testid="chat-migration-row"]';

async function openRow(page: Page): Promise<void> {
  await page.goto(fixture("chat-migration-row"));
  await page.waitForFunction(
    () => window.__chatMigrationRowProbe?.ready === true,
  );
  await page.evaluate(() =>
    window.__chatMigrationRowProbe?.show("could-not-finish"),
  );
  await expect(page.locator(ROW)).toHaveAttribute(
    "data-state",
    "could-not-finish",
  );
  await nextFrames(page, 3);
}

async function box(target: Locator) {
  const found = await target.boundingBox();
  if (found === null) throw new Error("the element has no box");
  return found;
}

/** The software keyboard's inset, as the browser reports it: the visual viewport shrinks. */
async function raiseKeyboard(page: Page, up: boolean): Promise<void> {
  await page.evaluate((raised) => {
    const viewport = window.visualViewport;
    if (viewport === null) throw new Error("no visual viewport");
    Object.defineProperty(viewport, "height", {
      configurable: true,
      get: () =>
        raised
          ? document.documentElement.clientHeight - 300
          : document.documentElement.clientHeight,
    });
    viewport.dispatchEvent(new Event("resize"));
  }, up);
  await nextFrames(page, 3);
}

for (const width of [360, 390] as const) {
  test.describe(`phone ${String(width)} wide`, () => {
    test.use({
      viewport: { width, height: 800 },
      isMobile: true,
      hasTouch: true,
      deviceScaleFactor: 1,
    });

    test("the sentence takes the whole width and its buttons share the line below", async ({
      page,
    }) => {
      await openRow(page);
      if (SHOTS_DIR !== undefined) {
        await page.screenshot({
          path: `${SHOTS_DIR}/fix11-${SIDE}-${String(width)}.png`,
          clip: { x: 0, y: 0, width, height: 260 },
        });
      }

      const row = await box(page.locator(ROW));
      const sentence = await box(page.locator(`${ROW} > span`).first());
      // Whole width: the row's padding is 16px a side.
      expect(sentence.width).toBeGreaterThanOrEqual(row.width - 32 - 1);
      for (const button of await page.locator(ROW).getByRole("button").all()) {
        const buttonBox = await box(button);
        expect(buttonBox.y).toBeGreaterThanOrEqual(
          sentence.y + sentence.height - 1,
        );
      }
      // Two lines of sentence and one of buttons, not four or five lines.
      expect(row.height).toBeLessThanOrEqual(100);
    });

    test("the row is hidden while the keyboard is up and back when it goes down", async ({
      page,
    }) => {
      await openRow(page);
      await expect(page.locator(ROW)).toBeVisible();

      await raiseKeyboard(page, true);
      await expect(page.locator(ROW)).toBeHidden();

      await raiseKeyboard(page, false);
      await expect(page.locator(ROW)).toBeVisible();
    });
  });
}

test.describe("desktop", () => {
  test.use({ viewport: { width: 1200, height: 700 } });

  test("the sentence and its buttons share one line, as before", async ({
    page,
  }) => {
    await openRow(page);

    const row = await box(page.locator(ROW));
    const sentence = await box(page.locator(`${ROW} > span`).first());
    for (const button of await page.locator(ROW).getByRole("button").all()) {
      const buttonBox = await box(button);
      // On the sentence's line, not under it.
      expect(buttonBox.y).toBeLessThan(sentence.y + sentence.height);
    }
    // Measured before the phone's layout: one 45px line.
    expect(Math.abs(row.height - 45)).toBeLessThanOrEqual(1);
  });
});
