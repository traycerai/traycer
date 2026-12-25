import { expect, test, type FrameLocator, type Page } from "@playwright/test";

import { fixture, nextFrames } from "./support/fixtures.ts";
import {
  findBar,
  findBox,
  openFindFixture,
  painted,
  reading,
} from "./support/page-find.ts";

// Find on a canvas: silent on the overview, and on a board in full view the
// same search a page has, through the real canvas and its sandboxed frames.

test.use({ viewport: { width: 1200, height: 720 } });

declare global {
  interface Window {
    /** Keeps a page's find answers from the app until they are delivered. */
    __findAnswers: {
      readonly hold: () => void;
      readonly stopHolding: () => void;
      readonly count: () => number;
      readonly deliver: () => void;
    };
  }
}

/**
 * Goes in before the app: Chrome runs a window's listeners in the order they
 * were added, and this one has to run before the app's.
 */
function installAnswerHold(): void {
  if (window !== window.top) return;
  let holding = false;
  const held: MessageEvent<unknown>[] = [];
  window.addEventListener(
    "message",
    (event: MessageEvent<{ readonly method?: string } | null>) => {
      if (!holding || event.data?.method !== "traycer/notifications/find")
        return;
      event.stopImmediatePropagation();
      held.push(event);
    },
  );
  window.__findAnswers = {
    hold: () => {
      holding = true;
    },
    stopHolding: () => {
      holding = false;
    },
    count: () => held.length,
    deliver: () => {
      for (const { data, source, origin } of held.splice(0))
        window.dispatchEvent(
          new MessageEvent("message", { data, source, origin }),
        );
    },
  };
}

const STYLE = `<style>body { margin:0; padding:24px; font:16px/1.4 sans-serif } p { margin:0; height:50px }</style>`;

/** 48 rows, "harbour" near the top, in the middle and near the bottom. */
const TALL_ROWS = Array.from({ length: 48 }, (_, index) => {
  if (index === 2 || index === 24) return "<p>A harbour row.</p>";
  if (index === 46) return `<p id="bottom">The last harbour row.</p>`;
  return `<p>Row ${String(index)}</p>`;
}).join("");

const BOARDS = {
  "boards/tall.html": `${STYLE}<h1>Tall board</h1>${TALL_ROWS}`,
  "boards/short.html": `${STYLE}<h1>Short board</h1><p>One harbour here.</p>`,
};

function board(page: Page, title: "Tall" | "Short"): FrameLocator {
  return page.frameLocator(`iframe[title="${title}"]`);
}

async function openOverview(page: Page): Promise<void> {
  await openFindFixture(page, fixture("board-find"), BOARDS);
  await expect(board(page, "Tall").locator("h1")).toHaveText("Tall board");
  await expect(board(page, "Short").locator("h1")).toHaveText("Short board");
}

async function openTallBoard(page: Page): Promise<void> {
  await openOverview(page);
  await page.getByRole("button", { name: "Play Tall fullscreen" }).click();
  await expect(
    page.getByRole("button", { name: "Back to canvas" }),
  ).toBeVisible();
}

async function find(page: Page, words: string): Promise<void> {
  await page.keyboard.press("Control+f");
  await expect(findBox(page)).toBeFocused();
  await page.keyboard.type(words);
}

test("Find does nothing on the canvas overview", async ({ page }) => {
  await openOverview(page);
  await page.locator("#outside").focus();
  await page.keyboard.press("Control+f");
  await nextFrames(page, 2);
  await expect(findBar(page)).toHaveCount(0);

  // Nothing was left open either, for a board's full view to bring up.
  await page.getByRole("button", { name: "Play Tall fullscreen" }).click();
  await expect(
    page.getByRole("button", { name: "Back to canvas" }),
  ).toBeVisible();
  await nextFrames(page, 2);
  await expect(findBar(page)).toHaveCount(0);
});

test("a board in full view is searched like a page, from inside it and expanded", async ({
  page,
}) => {
  await openTallBoard(page);
  await board(page, "Tall").locator("h1").click();
  await find(page, "harbour");
  await expect(reading(page)).toHaveText("1 of 3");
  expect(await painted(board(page, "Tall"))).toBe(3);
  await page.keyboard.press("Enter");
  await expect(reading(page)).toHaveText("2 of 3");

  await page.getByRole("button", { name: "Expand" }).click();
  await page.getByRole("button", { name: "Close", exact: true }).focus();
  await page.keyboard.press("Control+f");
  await expect(findBox(page)).toBeFocused();
});

test("stepping to a hit far down a tall board at full width brings it into view", async ({
  page,
}) => {
  await openTallBoard(page);
  await page.getByRole("button", { name: "Fill width" }).click();
  const bottom = board(page, "Tall").locator("#bottom");
  await find(page, "harbour");
  await expect(reading(page)).toHaveText("1 of 3");
  await expect(bottom).not.toBeInViewport();

  await page.keyboard.press("Shift+Enter");

  await expect(reading(page)).toHaveText("3 of 3");
  await expect(bottom).toBeInViewport();
});

test("a late answer does not move the canvas, after new words or after Escape", async ({
  page,
}) => {
  await page.addInitScript(installAnswerHold);
  await openTallBoard(page);
  await page.getByRole("button", { name: "Fill width" }).click();
  const bottom = board(page, "Tall").locator("#bottom");
  await find(page, "harbour");
  await expect(reading(page)).toHaveText("1 of 3");
  /** Steps back to the last hit, far down, and keeps the page's answer. */
  const holdAStepToTheBottom = async (): Promise<void> => {
    await page.evaluate(() => window.__findAnswers.hold());
    await page.keyboard.press("Shift+Enter");
    await expect
      .poll(() => page.evaluate(() => window.__findAnswers.count()))
      .toBe(1);
    await page.evaluate(() => window.__findAnswers.stopHolding());
  };
  const deliver = async (): Promise<void> => {
    await page.evaluate(() => window.__findAnswers.deliver());
    await nextFrames(page, 3);
  };

  // An answer that still counts moves the canvas, however late it is.
  await holdAStepToTheBottom();
  await deliver();
  await expect(bottom).toBeInViewport();

  await page.keyboard.press("Enter");
  await expect(bottom).not.toBeInViewport();
  await holdAStepToTheBottom();
  await page.keyboard.press("Control+a");
  await page.keyboard.type("Tall board");
  await expect(reading(page)).toHaveText("1 of 1");
  await deliver();
  await expect(bottom).not.toBeInViewport();

  await page.keyboard.press("Control+a");
  await page.keyboard.type("harbour");
  await expect(reading(page)).toHaveText("1 of 3");
  await holdAStepToTheBottom();
  await page.keyboard.press("Escape");
  await expect(findBar(page)).toHaveCount(0);
  await deliver();
  await expect(bottom).not.toBeInViewport();
});

test("Next and Previous board search the board shown and clear the one left", async ({
  page,
}) => {
  await openTallBoard(page);
  await find(page, "harbour");
  await expect(reading(page)).toHaveText("1 of 3");

  await page.getByRole("button", { name: "Next board" }).click();
  await expect(reading(page)).toHaveText("1 of 1");
  expect(await painted(board(page, "Short"))).toBe(1);
  await expect.poll(() => painted(board(page, "Tall"))).toBe(0);

  await page.getByRole("button", { name: "Previous board" }).click();
  await expect(reading(page)).toHaveText("1 of 3");
  await expect.poll(() => painted(board(page, "Short"))).toBe(0);
});

test("Escape in the bar closes only the bar: the full view stays, expanded or not", async ({
  page,
}) => {
  await openTallBoard(page);
  const fullView = page.getByRole("button", { name: "Back to canvas" });
  await find(page, "harbour");
  await page.keyboard.press("Escape");
  await expect(findBar(page)).toHaveCount(0);
  await nextFrames(page, 2);
  await expect(fullView).toBeVisible();

  await page.getByRole("button", { name: "Expand" }).click();
  await page.keyboard.press("Control+f");
  await expect(findBox(page)).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(findBar(page)).toHaveCount(0);
  await nextFrames(page, 2);
  await expect(fullView).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Close", exact: true }),
  ).toBeVisible();
});

test("an Escape that cancels a composition in the box leaves the full view and the bar open", async ({
  page,
}) => {
  await openTallBoard(page);
  await find(page, "harbour");

  // While an input method composes, Escape arrives named "Process". The bar
  // reads the name and leaves it be; the full view reads the physical key.
  await findBox(page).dispatchEvent("keydown", {
    key: "Process",
    code: "Escape",
    isComposing: true,
  });
  await nextFrames(page, 2);

  await expect(
    page.getByRole("button", { name: "Back to canvas" }),
  ).toBeVisible();
  await expect(findBar(page)).toBeVisible();
});
