import { expect, test, type Locator, type Page } from "@playwright/test";

import { fixture, nextFrames } from "./support/fixtures.ts";

// The delivery label and the clock must share one stable corner.

declare global {
  interface Window {
    __firstBubble?: {
      readonly width: number;
      readonly height: number;
      readonly fontsLoaded: boolean;
    };
    __firstFrame?: Size;
  }
}

interface Size {
  readonly width: number;
  readonly height: number;
}

const SHORT_TEXT = "A short note";
const LONG_TEXT =
  "Looks good. Please apply it to both suites, run them once each, and tell me if anything takes longer than it used to before you open the pull request, and keep the two suites that set their own timeouts as they are.";

/** The last message's state until the host accepts it. */
const STATES = [
  { name: "sending", query: "" },
  { name: "setting-up", query: "?status=Setting%20up" },
  { name: "waiting", query: "?status=Sent" },
] as const;

const VIEWPORTS = [
  {
    name: "desktop 1280",
    shot: "1280",
    use: {
      viewport: { width: 1280, height: 900 },
      colorScheme: "dark",
      deviceScaleFactor: 1,
    },
  },
  {
    name: "phone 390",
    shot: "390",
    use: {
      viewport: { width: 390, height: 844 },
      colorScheme: "dark",
      isMobile: true,
      hasTouch: true,
      deviceScaleFactor: 1,
    },
  },
] as const;

/**
 * Records the size of the last person's bubble on the very first frame it is
 * drawn (`__firstFrame`) and on the first frame drawn once the page's fonts
 * are loaded (`__firstBubble`), before the page's own scripts act. A web font
 * that arrives after the first frame swaps the face on every bubble alike, so
 * what this change claims is "constant from first paint once the font is
 * drawn"; the swap itself is held and measured in
 * `courier-bubble-stamp-room.spec.ts`.
 */
async function recordFirstPaint(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const look = (): void => {
      const bubbles = document.querySelectorAll(
        "[data-user-message-display] .rounded-4xl",
      );
      if (bubbles.length === 0) {
        requestAnimationFrame(look);
        return;
      }
      const last = bubbles[bubbles.length - 1];
      const box = last.getBoundingClientRect();
      window.__firstFrame ??= { width: box.width, height: box.height };
      if (document.fonts.status !== "loaded") {
        requestAnimationFrame(look);
        return;
      }
      window.__firstBubble = {
        width: box.width,
        height: box.height,
        fontsLoaded: true,
      };
    };
    requestAnimationFrame(look);
  });
}

/** The first frame's size once the fonts are loaded. */
async function firstPaint(page: Page): Promise<Size> {
  await page.waitForFunction(() => window.__firstBubble !== undefined);
  const seen = await page.evaluate(() => window.__firstBubble);
  if (seen === undefined) throw new Error("no first paint was recorded");
  return { width: seen.width, height: seen.height };
}

/** `query` with the message's text from the first paint. */
function withText(query: string, text: string): string {
  return `${query === "" ? "?" : `${query}&`}text=${encodeURIComponent(text)}`;
}

async function open(page: Page, query: string, shown: string): Promise<void> {
  await page.goto(`${fixture("courier-bubble-time")}${query}`);
  await page.waitForFunction(() => window.__bubbleTime?.ready === true);
  await page.evaluate(() => {
    document.documentElement.classList.add("dark");
  });
  await expect(page.getByText("Sure, on it.")).toBeVisible();
  await expect(page.getByText(shown)).toBeVisible();
  await page.evaluate(() => document.fonts.ready);
  await settle(page);
}

/** Frames until the list's rows stop changing height. */
function settle(page: Page): Promise<void> {
  return page.evaluate(async () => {
    const read = (): string =>
      [...document.querySelectorAll("[data-row-key]")]
        .map((row) => row.getBoundingClientRect().height)
        .join();
    let previous = read();
    for (let agreeing = 0, frames = 0; agreeing < 5; frames += 1) {
      if (frames > 300) throw new Error("the rows never settled");
      await new Promise<void>((resolve) => {
        requestAnimationFrame(() => {
          resolve();
        });
      });
      const now = read();
      agreeing = now === previous ? agreeing + 1 : 0;
      previous = now;
    }
  });
}

/** The person's last bubble: the one the host has not accepted. */
function personBubble(page: Page): Locator {
  return page
    .locator("[data-row-key]")
    .last()
    .locator("[data-user-message-display] .rounded-4xl")
    .first();
}

async function sizeOf(target: Locator): Promise<Size> {
  return target.evaluate((node) => {
    const box = node.getBoundingClientRect();
    return { width: box.width, height: box.height };
  });
}

async function setLastText(page: Page, text: string): Promise<void> {
  await page.evaluate((next) => {
    window.__bubbleTime?.setLastText(next);
  }, text);
  await nextFrames(page, 6);
  await settle(page);
}

async function accept(page: Page): Promise<void> {
  await page.evaluate(() => {
    window.__bubbleTime?.accept();
  });
  await expect(
    personBubble(page).getByText(/^(Sending…|Waiting)$/u),
  ).toHaveCount(0);
  await nextFrames(page, 4);
  await settle(page);
}

/** A clock label as the fixture's locale writes it: "10:11 AM" or "10:11". */
const CLOCK = /^\d{1,2}:\d{2}(\s?[AP]M)?$/u;

/** The bot's turn that says one thing and ends on a command card. */
function cardRow(page: Page): Locator {
  return page
    .locator("[data-message-id]")
    .filter({ hasText: "Running both suites now." });
}

test("hovering over Waiting explains that the message arrived, and the explanation closes on pickup", async ({
  page,
}) => {
  await open(page, "?status=Sent", SHORT_TEXT);
  const stamp = personBubble(page).getByTestId("courier-bubble-stamp");
  await stamp.getByText("Waiting").hover();
  await expect(page.getByRole("tooltip")).toHaveText(
    "Your message was sent. The bot hasn’t picked it up yet.",
  );
  await accept(page);
  await expect(stamp.locator("time")).toHaveText(CLOCK);
  await expect(page.getByRole("tooltip")).toHaveCount(0);
});

for (const { name, shot, use } of VIEWPORTS) {
  test.describe(name, () => {
    test.use(use);

    for (const state of STATES) {
      test(`${state.name}: the bubble keeps the same width and height from the first frame with the font drawn to taken, for short and long text`, async ({
        page,
      }, testInfo) => {
        await recordFirstPaint(page);
        await open(page, state.query, SHORT_TEXT);
        const first = await firstPaint(page);
        testInfo.annotations.push({
          type: "very first frame",
          description: JSON.stringify(
            await page.evaluate(() => window.__firstFrame),
          ),
        });

        const sending = await sizeOf(personBubble(page));
        expect(sending).toEqual(first);
        const expected = {
          sending: "Sending…",
          waiting: "Waiting",
          "setting-up": CLOCK,
        }[state.name];
        await expect(
          personBubble(page).getByTestId("courier-bubble-stamp"),
        ).toHaveText(expected);
        await personBubble(page).scrollIntoViewIfNeeded();
        await page.screenshot({
          path: testInfo.outputPath(`state-${state.name}-${shot}.png`),
        });
        await accept(page);
        const taken = await sizeOf(personBubble(page));
        expect(taken).toEqual(sending);
        await page.screenshot({
          path: testInfo.outputPath(
            `state-settled-after-${state.name}-${shot}.png`,
          ),
        });

        // The same message, long, drawn with its text from the first frame.
        await open(page, withText(state.query, LONG_TEXT), LONG_TEXT);
        const longFirst = await firstPaint(page);
        const longSending = await sizeOf(personBubble(page));
        expect(longSending).toEqual(longFirst);
        await expect(
          personBubble(page).getByTestId("courier-bubble-stamp"),
        ).toHaveText(expected);
        await accept(page);
        expect(await sizeOf(personBubble(page))).toEqual(longSending);
      });
    }

    test("the three states draw one box for the same text", async ({
      page,
    }) => {
      const sizes: Size[] = [];
      for (const state of STATES) {
        await open(page, state.query, SHORT_TEXT);
        sizes.push(await sizeOf(personBubble(page)));
      }
      await accept(page);
      sizes.push(await sizeOf(personBubble(page)));
      for (const size of sizes) expect(size).toEqual(sizes[0]);
    });

    test("the person's time has a bot's type and alignment after pickup", async ({
      page,
    }, testInfo) => {
      await recordFirstPaint(page);
      await open(page, "", SHORT_TEXT);
      await accept(page);

      const corner = (bubble: Locator): Promise<unknown> =>
        bubble.evaluate((node) => {
          const stamp = node.querySelector<HTMLElement>(
            '[data-testid="courier-bubble-stamp"]',
          );
          const time = stamp?.querySelector("time");
          if (time === undefined || time === null) {
            throw new Error("no time in the bubble");
          }
          const style = getComputedStyle(time);
          const box = node.getBoundingClientRect();
          const inner = time.getBoundingClientRect();
          const border = parseFloat(getComputedStyle(node).borderRightWidth);
          const borderBottom = parseFloat(
            getComputedStyle(node).borderBottomWidth,
          );
          return {
            fontSize: style.fontSize,
            lineHeight: style.lineHeight,
            variantNumeric: style.fontVariantNumeric,
            insideRight: inner.right <= box.right - border + 0.5,
            insideBottom: inner.bottom <= box.bottom - borderBottom + 0.5,
            rightGap: Math.round((box.right - border - inner.right) * 2) / 2,
            bottomGap:
              Math.round((box.bottom - borderBottom - inner.bottom) * 2) / 2,
          };
        });

      const person = await corner(personBubble(page));
      const botBubble = page
        .locator("[data-courier-bubble]")
        .filter({ hasText: "Sure, on it." })
        .first();
      const bot = await corner(botBubble);
      expect(person).toEqual(bot);
      expect(person).toMatchObject({
        insideRight: true,
        insideBottom: true,
        variantNumeric: expect.stringContaining("tabular-nums"),
      });
      await expect(
        personBubble(page).getByTestId("courier-bubble-stamp").locator("time"),
      ).toHaveCount(1);
      expect(await firstPaint(page)).toEqual(await sizeOf(personBubble(page)));

      await personBubble(page).scrollIntoViewIfNeeded();
      await page.screenshot({
        path: testInfo.outputPath(`person-beside-bot-${shot}.png`),
      });
    });

    test("hiding times leaves only the active delivery label", async ({
      page,
    }) => {
      for (const state of STATES) {
        await open(
          page,
          `${state.query === "" ? "?" : `${state.query}&`}timestamps=hidden`,
          SHORT_TEXT,
        );
        const bubble = personBubble(page);
        await expect(bubble.locator("time")).toHaveCount(0);
        const stamp = bubble.getByTestId("courier-bubble-stamp");
        if (state.name === "setting-up") {
          await expect(stamp).toHaveCount(0);
        } else {
          await expect(stamp).toHaveText(
            state.name === "waiting" ? "Waiting" : "Sending…",
          );
        }
      }
      await accept(page);
      await expect(personBubble(page).locator("time")).toHaveCount(0);
    });

    test("with Timestamps shown the person's taken bubble shows its time", async ({
      page,
    }) => {
      await open(page, "", SHORT_TEXT);
      await accept(page);
      const stamp = personBubble(page).getByTestId("courier-bubble-stamp");
      await expect(stamp.locator("time")).toHaveCount(1);
      await expect(stamp.locator("time")).toHaveText(CLOCK);
    });

    test("a bot's run that ends on a card has its time under the card", async ({
      page,
    }, testInfo) => {
      await open(page, "?cardRun", SHORT_TEXT);
      const row = cardRow(page);
      await expect(row).toHaveCount(1);
      await row.scrollIntoViewIfNeeded();
      const card = await row.evaluate((node, source) => {
        const spans = [...node.querySelectorAll("span")].filter(
          (span) =>
            span.children.length === 0 &&
            new RegExp(source, "u").test(span.textContent),
        );
        const last = spans.at(-1);
        const rowBox = node.getBoundingClientRect();
        return {
          found: last !== undefined,
          bottomInRow:
            last === undefined
              ? false
              : last.getBoundingClientRect().bottom <= rowBox.bottom + 0.5,
        };
      }, CLOCK.source);
      expect(card).toEqual({ found: true, bottomInRow: true });
      await page.screenshot({
        path: testInfo.outputPath(`card-run-time-${shot}.png`),
      });
    });

    test("with Timestamps hidden the run's time under the card is not drawn, and no bubble shows a time", async ({
      page,
    }, testInfo) => {
      await open(page, "?cardRun&timestamps=hidden", SHORT_TEXT);
      const row = cardRow(page);
      await expect(row).toHaveCount(1);
      await row.scrollIntoViewIfNeeded();
      const clocks = await row.evaluate((node, source) => {
        return [...node.querySelectorAll("span, time")].filter(
          (element) =>
            element.children.length === 0 &&
            new RegExp(source, "u").test(element.textContent),
        ).length;
      }, CLOCK.source);
      expect(clocks).toBe(0);
      await expect(page.locator("time")).toHaveCount(0);
      await expect(page.getByTestId("courier-bubble-stamp")).toHaveText(
        "Sending…",
      );
      await accept(page);
      await expect(page.locator("time")).toHaveCount(0);
      await page.screenshot({
        path: testInfo.outputPath(`card-run-hidden-${shot}.png`),
      });
    });
  });
}

for (const { name, shot, use } of VIEWPORTS) {
  test.describe(`${name}, zoomed`, () => {
    test.use({ ...use, deviceScaleFactor: 2 });

    test("the person's bubble in each state, and settled, at 2x", async ({
      page,
    }, testInfo) => {
      for (const state of STATES) {
        await open(page, state.query, SHORT_TEXT);
        await personBubble(page).scrollIntoViewIfNeeded();
        await personBubble(page).screenshot({
          path: testInfo.outputPath(`zoom-${state.name}-${shot}.png`),
        });
      }
      await setLastText(page, LONG_TEXT);
      await personBubble(page).screenshot({
        path: testInfo.outputPath(`zoom-waiting-long-${shot}.png`),
      });
      await accept(page);
      await personBubble(page).screenshot({
        path: testInfo.outputPath(`zoom-settled-${shot}.png`),
      });
      await page
        .locator("[data-courier-bubble]")
        .filter({ hasText: "Sure, on it." })
        .first()
        .screenshot({
          path: testInfo.outputPath(`zoom-bot-bubble-${shot}.png`),
        });
    });
  });
}
