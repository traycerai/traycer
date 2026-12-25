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
  readonly terminal: {
    readonly write: (data: string) => void;
    readonly focus: () => void;
    readonly blur: () => void;
  } | null;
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

/**
 * Clicks a text box, and returns once the engine has reported every caret move
 * so far. Chrome holds each report (`selectionchange`) back until its next
 * frame, and one that came after the clock had moved on would be a new touch.
 *
 * A click that leaves the caret where it was brings no report to wait for. So
 * this moves the caret of an input of its own: reports arrive in order, and
 * that one comes after all the others.
 */
async function clickInto(box: Locator): Promise<void> {
  await box.click();
  await box.evaluate(
    ({ ownerDocument }) =>
      new Promise<void>((resolve) => {
        const input = ownerDocument.createElement("input");
        input.hidden = true;
        input.value = "text";
        input.addEventListener("selectionchange", () => {
          input.remove();
          resolve();
        });
        ownerDocument.body.append(input);
        input.setSelectionRange(0, 1);
      }),
  );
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
      await clickInto(editorOf(page));
      await pass(page, ALMOST_FIVE_MINUTES);
      expect(await caretOf(page)).toBe("auto");
      await pass(page, 1_000);
      expect(await caretOf(page)).toBe("manual");

      await touch.act(page);
      await expect.poll(() => caretOf(page)).toBe("auto");
    });
  }
});

for (const name of ["One line", "Several lines"]) {
  test(`the caret of the plain text box "${name}" rests`, async ({ page }) => {
    await open(page);
    const box = page.getByRole("textbox", { name });
    await clickInto(box);
    await pass(page, ALMOST_FIVE_MINUTES);
    expect(await styleOf(box, "caret-animation")).toBe("auto");
    await pass(page, 1_000);
    expect(await styleOf(box, "caret-animation")).toBe("manual");
  });
}

test("a CodeMirror editor's own cursor rests, and blinks again at a key", async ({
  page,
}) => {
  await open(page);
  await clickInto(page.getByRole("textbox", { name: "Document" }));
  const cursor = page.locator(".cm-cursorLayer");
  expect(await styleOf(cursor, "animation-name")).toMatch(/^cm-blink/);
  await pass(page, ALMOST_FIVE_MINUTES + 1_000);
  expect(await styleOf(cursor, "animation-name")).toBe("none");

  await page.keyboard.press("a");
  await expect
    .poll(() => styleOf(cursor, "animation-name"))
    .toMatch(/^cm-blink/);
});

test("a CodeMirror editor's own cursor goes on blinking where the engine can't hold its caret still", async ({
  page,
}) => {
  await open(page);
  // Such an engine skips the rules that ask for the property.
  await page.evaluate(() => {
    const skip = (owner: CSSStyleSheet | CSSGroupingRule): void => {
      for (let index = owner.cssRules.length - 1; index >= 0; index -= 1) {
        const rule = owner.cssRules[index];
        if (
          rule instanceof CSSSupportsRule &&
          rule.conditionText.includes("caret-animation")
        ) {
          owner.deleteRule(index);
        } else if (rule instanceof CSSGroupingRule) {
          skip(rule);
        }
      }
    };
    for (const sheet of document.styleSheets) skip(sheet);
  });
  await clickInto(page.getByRole("textbox", { name: "Document" }));
  await pass(page, ALMOST_FIVE_MINUTES + 1_000);
  await expect(page.locator("html")).toHaveAttribute("data-caret-resting");
  expect(
    await styleOf(page.locator(".cm-cursorLayer"), "animation-name"),
  ).toMatch(/^cm-blink/);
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
      // No key and no press reaches the page: the focus alone counts.
      by: "a return from another app",
      act: (page: Page) =>
        page.evaluate(() => {
          window.__caretRests?.terminal?.blur();
          window.__caretRests?.terminal?.focus();
        }),
    },
  ]) {
    test(`rests, and blinks again at ${touch.by}`, async ({ page }) => {
      await openAtRest(page);
      await touch.act(page);
      await page.clock.runFor(TERMINAL_BLINK_MS);
      expect(blinks(await paintedOverTime(page))).toBe(true);
    });
  }

  /** How many timers of up to half a blink the page sets while a minute passes. */
  async function blinkTimersInAMinute(page: Page): Promise<number> {
    const timers = await page.evaluateHandle((blink) => {
      const count = { set: 0 };
      const setTimer = window.setTimeout.bind(window);
      Object.assign(window, {
        setTimeout: (run: () => void, delay: number | undefined) => {
          if (delay !== undefined && delay > 0 && delay <= blink)
            count.set += 1;
          return setTimer(run, delay);
        },
      });
      return count;
    }, TERMINAL_BLINK_MS);
    await page.clock.runFor(60_000);
    return timers.evaluate(({ set }) => set);
  }

  // Rows painted again more often than it blinks hold the blink back, so the
  // cursor is drawn solid all along and only its timers tell that it rests.
  test("rests while output goes on repainting rows and leaves it in place", async ({
    page,
  }) => {
    await open(page);
    await page.getByTestId("terminal").click();
    await page.evaluate((blink) => {
      window.setInterval(() => {
        window.__caretRests?.terminal?.write("\x1b7\x1b[4;1Hworking\x1b8");
      }, blink / 2);
    }, TERMINAL_BLINK_MS);
    expect(await blinkTimersInAMinute(page)).toBeGreaterThan(0);

    // Played tick by tick, these minutes alone take longer than a test may. The
    // output has to run on across the fifth, so only what lies before is a step.
    await pass(page, 4 * 60_000 - 10_000);
    await page.clock.runFor(10_000 + TERMINAL_BLINK_MS);
    expect(await blinkTimersInAMinute(page)).toBe(0);
    expect(await paintedOverTime(page)).toEqual(Array(HALF_BLINKS).fill(true));
  });

  /** How often its cursor is painted or wiped while a minute passes. */
  async function drawsInAMinute(page: Page): Promise<number> {
    const draws = await page
      .locator("canvas.xterm-cursor-layer")
      .evaluateHandle((canvas: HTMLCanvasElement) => {
        const count = { calls: 0 };
        const context = canvas.getContext("2d");
        if (context === null)
          throw new Error("The cursor layer has no context");
        const wipe = context.clearRect.bind(context);
        context.clearRect = (x, y, width, height) => {
          count.calls += 1;
          wipe(x, y, width, height);
        };
        return count;
      });
    await page.clock.runFor(60_000);
    return draws.evaluate(({ calls }) => calls);
  }

  test("left at rest, is not drawn again by typing in another box", async ({
    page,
  }) => {
    await openAtRest(page);
    await page.getByRole("textbox", { name: "Document" }).click();
    await page.keyboard.type("hello");
    await page.clock.runFor(TERMINAL_BLINK_MS);
    expect(await drawsInAMinute(page)).toBe(0);

    await page.getByTestId("terminal").click();
    expect(await drawsInAMinute(page)).toBeGreaterThan(0);
  });
});
