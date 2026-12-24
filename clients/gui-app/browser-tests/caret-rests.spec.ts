import { expect, test, type Locator, type Page } from "@playwright/test";
import { fixture } from "./support/fixtures.ts";

// A cursor left untouched for five minutes stands still, drawn solid, and the
// next touch brings its blink back. What starts and ends the rest is decided
// in `src/lib/dom/__tests__/caret-rest.test.ts`; here is what jsdom cannot
// decide: that the style reaches the real boxes, and what a terminal paints.
// The page's clock is paused, so five minutes are one step.

interface CaretRestsProbe {
  readonly composer: {
    readonly isReady: () => boolean;
    readonly insertDictatedText: (text: string) => void;
  } | null;
  readonly terminal: { readonly write: (data: string) => void } | null;
}

declare global {
  interface Window {
    __caretRests?: CaretRestsProbe;
  }
}

const ALMOST_FIVE_MINUTES = 299_000;
const TERMINAL_BLINK_MS = 600;
const HALF_BLINKS = 5;

async function open(page: Page): Promise<void> {
  await page.clock.install({ time: new Date("2026-01-01T00:00:00Z") });
  await page.goto(fixture("caret-rests"));
  await page.waitForFunction(
    () =>
      window.__caretRests?.composer?.isReady() === true &&
      window.__caretRests.terminal !== null,
  );
  await page.clock.pauseAt(new Date("2026-01-01T01:00:00Z"));
}

async function pass(page: Page, milliseconds: number): Promise<void> {
  await page.clock.fastForward(milliseconds);
  // The frame a terminal paints in.
  await page.clock.runFor(50);
}

function styleOf(box: Locator, property: string): Promise<string> {
  return box.evaluate(
    (element, name) => getComputedStyle(element).getPropertyValue(name),
    property,
  );
}

test.describe("the message box", () => {
  const editorOf = (page: Page) =>
    page.getByTestId("message-box").getByRole("textbox");
  const caretOf = (page: Page) => styleOf(editorOf(page), "caret-animation");

  for (const touch of [
    { by: "a key", act: (page: Page) => page.keyboard.press("a") },
    { by: "a click", act: (page: Page) => editorOf(page).click() },
    {
      by: "a dictated word",
      act: (page: Page) =>
        page.evaluate(() =>
          window.__caretRests?.composer?.insertDictatedText("word"),
        ),
    },
  ]) {
    test(`rests, and blinks again at ${touch.by}`, async ({ page }) => {
      await open(page);
      await editorOf(page).click();
      await pass(page, ALMOST_FIVE_MINUTES);
      expect(await caretOf(page)).toBe("auto");
      await pass(page, 1_000);
      expect(await caretOf(page)).toBe("manual");

      await touch.act(page);
      await expect.poll(() => caretOf(page)).toBe("auto");
    });
  }
});

test("a CodeMirror editor's own cursor rests, and blinks again at a key", async ({
  page,
}) => {
  await open(page);
  await page.getByRole("textbox", { name: "Document" }).click();
  const cursor = page.locator(".cm-cursorLayer");
  expect(await styleOf(cursor, "animation-name")).toMatch(/^cm-blink/);
  await pass(page, ALMOST_FIVE_MINUTES + 1_000);
  expect(await styleOf(cursor, "animation-name")).toBe("none");

  await page.keyboard.press("a");
  await expect
    .poll(() => styleOf(cursor, "animation-name"))
    .toMatch(/^cm-blink/);
});

test.describe("a terminal", () => {
  /** Whether its cursor is painted, after each of five halves of a blink. */
  async function paintedOverTime(page: Page): Promise<boolean[]> {
    const painted: boolean[] = [];
    for (let half = 0; half < HALF_BLINKS; half += 1) {
      await page.clock.runFor(TERMINAL_BLINK_MS);
      painted.push(
        await page
          .locator("canvas.xterm-cursor-layer")
          .evaluate((canvas: HTMLCanvasElement) => {
            const pixels = canvas
              .getContext("2d")
              ?.getImageData(0, 0, canvas.width, canvas.height).data;
            return pixels?.some((value) => value !== 0) === true;
          }),
      );
    }
    return painted;
  }

  async function openAtRest(page: Page): Promise<void> {
    await open(page);
    await page.getByTestId("terminal").click();
    await pass(page, ALMOST_FIVE_MINUTES - 60_000);
    expect(blinks(await paintedOverTime(page))).toBe(true);
    await pass(page, 61_000);
    expect(await paintedOverTime(page)).toEqual(Array(HALF_BLINKS).fill(true));
  }

  function blinks(painted: readonly boolean[]): boolean {
    return painted.slice(1).every((now, index) => now !== painted[index]);
  }

  for (const touch of [
    {
      by: "a key that prints nothing",
      act: (page: Page) => page.keyboard.press("Shift"),
    },
    {
      by: "a click",
      act: (page: Page) => page.getByTestId("terminal").click(),
    },
    {
      by: "output that moves it",
      act: (page: Page) =>
        page.evaluate(() => window.__caretRests?.terminal?.write("done ")),
    },
    {
      by: "a return from another box",
      act: async (page: Page) => {
        await page.getByRole("textbox", { name: "Document" }).click();
        await page.getByTestId("terminal").click();
      },
    },
  ]) {
    test(`rests, and blinks again at ${touch.by}`, async ({ page }) => {
      await openAtRest(page);
      await touch.act(page);
      await page.clock.runFor(TERMINAL_BLINK_MS);
      expect(blinks(await paintedOverTime(page))).toBe(true);
    });
  }
});
