import { expect, test, type Page } from "@playwright/test";

import { SCROLLER } from "./support/courier-bubble-line.ts";
import { fixture, nextFrames, pinFixtureDate } from "./support/fixtures.ts";
import { installFrameReader } from "./support/painted-frames";

test.beforeEach(async ({ page }) => {
  await pinFixtureDate(page);
});

// The browser scrolls a chat by itself, and more than a view at once: to a
// control that takes the focus, or to a message a script brings into view. The
// rows this mounts above the message stand at estimates until they are
// measured, and measuring them must not carry the message away. Every test
// scrolls once and leaves the chat alone. Fixture
// `src/__tests__/browser/courier-bubble-line-room.tsx`.

declare global {
  interface Window {
    /** The watched message's top in every painted frame since the chat has scrolled. */
    __jump?: { readonly tops: readonly number[]; readonly stop: () => void };
  }
}

const FRAMES = 60;
const LAST = bubbleOf("message-20#running-three");

function bubbleOf(rowKey: string): string {
  return `[data-row-key="${rowKey}"] [data-courier-bubble]`;
}

async function open(page: Page): Promise<void> {
  await page.goto(`${fixture("courier-bubble-line-room")}?scene=side&extra=1`);
  await page.waitForFunction(
    () => window.__courierBubbleLineRoom?.ready === true,
  );
  await expect(page.locator(LAST)).toBeInViewport();
  await installFrameReader(page);
  await nextFrames(page, 10);
}

/** Reads the message's place in every painted frame, from the first the chat has scrolled in. */
async function watch(page: Page, message: string): Promise<void> {
  await page.evaluate(
    ({ scrollerSelector, message }) => {
      const scroller = document.querySelector(scrollerSelector);
      if (scroller === null) throw new Error("no scroller");
      window.__jump?.stop();
      const from = scroller.scrollTop;
      const tops: number[] = [];
      let first: number | undefined;
      const stop = window.__inEveryFrame((frame) => {
        if (first === undefined && scroller.scrollTop === from) return;
        first ??= frame;
        const box = document.querySelector(message)?.getBoundingClientRect();
        tops[frame - first] = box?.top ?? Number.NaN;
      });
      window.__jump = { tops, stop };
    },
    { scrollerSelector: SCROLLER, message },
  );
}

/**
 * The drawn message that stands farthest above or below the view, checked to be
 * more than a view away from it.
 */
async function farthestMessage(
  page: Page,
  side: "above" | "below",
): Promise<string> {
  const farthest = await page.evaluate(
    ({ scrollerSelector, side }) => {
      const scroller = document.querySelector(scrollerSelector);
      if (scroller === null) throw new Error("no scroller");
      const view = scroller.getBoundingClientRect();
      const drawn = Array.from(
        scroller.querySelectorAll("[data-row-key]:has([data-courier-bubble])"),
        (row) => {
          const box = row.getBoundingClientRect();
          return {
            rowKey: row.getAttribute("data-row-key") ?? "",
            distance:
              side === "above" ? view.top - box.bottom : box.top - view.bottom,
          };
        },
      ).sort((a, b) => b.distance - a.distance);
      return { ...drawn[0], view: view.height };
    },
    { scrollerSelector: SCROLLER, side },
  );
  expect(farthest.distance).toBeGreaterThan(farthest.view);
  return bubbleOf(farthest.rowKey);
}

async function expectMessageStays(page: Page, message: string): Promise<void> {
  await page.waitForFunction(
    (count) => (window.__jump?.tops.length ?? 0) >= count,
    FRAMES,
  );
  const tops = await page.evaluate(() => window.__jump?.tops ?? []);
  expect(Math.max(...tops) - Math.min(...tops)).toBeLessThanOrEqual(1);
  await expect(page.locator(message)).toBeInViewport({ ratio: 1 });
}

/** Leaves the two messages as the chat's only stops for Tab. */
async function onlyStops(
  page: Page,
  stops: readonly [string, string],
): Promise<void> {
  await page.evaluate(
    ({ scrollerSelector, stops }) => {
      const kept = stops.map((stop) => document.querySelector(stop));
      for (const element of document.querySelectorAll<HTMLElement>(
        `${scrollerSelector} *`,
      )) {
        if (kept.includes(element)) element.tabIndex = 0;
        else if (element.tabIndex >= 0) element.tabIndex = -1;
      }
    },
    { scrollerSelector: SCROLLER, stops },
  );
}

for (const view of [
  { name: "phone", width: 390, height: 844 },
  { name: "low desktop window", width: 700, height: 480 },
]) {
  test.describe(view.name, () => {
    test.use({ viewport: { width: view.width, height: view.height } });

    test("a message far up stays where a script brought it into view", async ({
      page,
    }) => {
      await open(page);
      const farUp = await farthestMessage(page, "above");
      await watch(page, farUp);

      await page.locator(farUp).evaluate((element) => {
        element.scrollIntoView({ block: "center" });
      });

      await expectMessageStays(page, farUp);
    });

    test("a message Shift+Tab reaches far up stays in view, and so does one Tab reaches far down", async ({
      page,
    }) => {
      await open(page);
      const farUp = await farthestMessage(page, "above");
      await onlyStops(page, [farUp, LAST]);
      await page.locator(LAST).focus();
      await watch(page, farUp);

      await page.keyboard.press("Shift+Tab");

      await expect(page.locator(farUp)).toBeFocused();
      await expectMessageStays(page, farUp);

      const farDown = await farthestMessage(page, "below");
      await onlyStops(page, [farUp, farDown]);
      await watch(page, farDown);

      await page.keyboard.press("Tab");

      await expect(page.locator(farDown)).toBeFocused();
      await expectMessageStays(page, farDown);
    });
  });
}
