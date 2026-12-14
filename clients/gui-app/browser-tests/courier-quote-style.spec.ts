import { expect, test, type Locator, type Page } from "@playwright/test";

import { fixture, nextFrames } from "./support/fixtures.ts";

// Reply quotes (in bot bubbles, person bubbles, and the composer reply bar)
// draw as rounded boxes with no coloured left border, and colour only the
// author name with `light-dark(...)` while keeping the quoted text in
// `--foreground`. Real Chromium resolves `light-dark(...)` against the app's
// theme `color-scheme` and computes actual border, radius and background paint.

const SCROLLER = '[data-testid="chat-messages-scroll"]';
const STRIP = '[data-testid="courier-bubble-quote"]';
const REPLY_BAR = '[data-testid="courier-reply-bar"]';

/**
 * Both `courier-quote-jump-chat` and `thread-header-bot` hash to the Red
 * mascot colour `#f08a7a`, whose clamped `courierQuoteColorPair` is
 * `{ light: "#85291f", dark: "#ffbaae" }`.
 */
const EXPECTED_AUTHOR_RGB = {
  light: "rgb(133, 41, 31)",
  dark: "rgb(255, 186, 174)",
} as const;

interface QuoteBoxStyles {
  readonly borderLeftWidth: string;
  readonly backgroundColor: string;
  readonly borderRadius: string;
  readonly authorColor: string;
  readonly textColor: string;
  readonly foregroundColor: string;
}

async function readQuoteBoxStyles(
  box: Locator,
  textSelector: string,
): Promise<QuoteBoxStyles> {
  return box.evaluate((node, selector) => {
    if (!(node instanceof HTMLElement)) {
      throw new Error("expected an HTMLElement for the quote box");
    }
    const author = node.querySelector("b");
    const quotedText = node.querySelector(selector);
    if (!(author instanceof HTMLElement)) {
      throw new Error("expected an author <b> inside the quote box");
    }
    if (!(quotedText instanceof HTMLElement)) {
      throw new Error(
        `expected quoted text (${selector}) inside the quote box`,
      );
    }
    const probe = document.createElement("span");
    probe.style.color = "var(--foreground)";
    node.appendChild(probe);
    const foregroundColor = getComputedStyle(probe).color;
    probe.remove();

    const boxStyle = getComputedStyle(node);
    return {
      borderLeftWidth: boxStyle.borderLeftWidth,
      backgroundColor: boxStyle.backgroundColor,
      borderRadius: boxStyle.borderRadius,
      authorColor: getComputedStyle(author).color,
      textColor: getComputedStyle(quotedText).color,
      foregroundColor,
    };
  }, textSelector);
}

function expectNoBarWithColouredAuthor(
  styles: QuoteBoxStyles,
  mode: "light" | "dark",
): void {
  expect(styles.borderLeftWidth).toBe("0px");
  expect(styles.backgroundColor).not.toBe("rgba(0, 0, 0, 0)");
  expect(styles.backgroundColor).not.toBe("transparent");
  expect(Number.parseFloat(styles.borderRadius)).toBeGreaterThan(0);
  expect(styles.authorColor).toBe(EXPECTED_AUTHOR_RGB[mode]);
  expect(styles.textColor).toBe(styles.foregroundColor);
  expect(styles.authorColor).not.toBe(styles.textColor);
}

function stripByAuthor(page: Page, author: string): Locator {
  return page
    .locator(STRIP)
    .filter({ has: page.locator(`b:text-is("${author}")`) });
}

for (const colorScheme of ["light", "dark"] as const) {
  test.describe(`${colorScheme} theme`, () => {
    test.use({
      colorScheme,
      viewport: { width: 1280, height: 800 },
    });

    test("bot and person reply quote strips draw no left border and resolve light-dark() on the author name", async ({
      page,
    }) => {
      await page.goto(fixture("courier-quote-jump"));
      await page.waitForFunction(() => window.__quoteJumpProbe?.ready === true);
      await expect(page.locator(SCROLLER)).toBeVisible();
      await expect(page.locator(STRIP)).toHaveCount(2);
      await nextFrames(page, 4);

      await expect(page.locator("html")).toHaveClass(
        new RegExp(`(^|\\s)${colorScheme}(\\s|$)`, "u"),
      );

      const personStrip = stripByAuthor(page, "Release helper");
      const botStrip = stripByAuthor(page, "You");

      for (const strip of [personStrip, botStrip]) {
        const styles = await readQuoteBoxStyles(
          strip,
          ":scope > span.truncate",
        );
        expectNoBarWithColouredAuthor(styles, colorScheme);
      }
    });

    test("the composer reply bar draws no left border and resolves light-dark() on the author name", async ({
      page,
    }) => {
      await page.goto(`${fixture("courier-thread-header")}?reply=1`);
      const bar = page.locator(REPLY_BAR);
      await expect(bar).toBeVisible();
      await nextFrames(page, 4);

      await expect(page.locator("html")).toHaveClass(
        new RegExp(`(^|\\s)${colorScheme}(\\s|$)`, "u"),
      );

      const quoteBox = bar.locator(":scope > span").first();
      const styles = await readQuoteBoxStyles(
        quoteBox,
        ":scope > span.truncate",
      );
      expectNoBarWithColouredAuthor(styles, colorScheme);
    });

    test("a plain markdown blockquote in a person bubble draws no left border and keeps its inset box", async ({
      page,
    }) => {
      await page.goto(`${fixture("courier-quote-jump")}?blockquote=1`);
      await page.waitForFunction(() => window.__quoteJumpProbe?.ready === true);
      await expect(page.locator(SCROLLER)).toBeVisible();
      const blockquote = page
        .locator("[data-courier-bubble-box] blockquote")
        .first();
      await expect(blockquote).toBeVisible();
      await nextFrames(page, 4);

      await expect(page.locator("html")).toHaveClass(
        new RegExp(`(^|\\s)${colorScheme}(\\s|$)`, "u"),
      );

      const boxStyles = await blockquote.evaluate((node) => {
        if (!(node instanceof HTMLElement)) {
          throw new Error("expected an HTMLElement for the blockquote");
        }
        const computed = getComputedStyle(node);
        return {
          borderLeftWidth: computed.borderLeftWidth,
          backgroundColor: computed.backgroundColor,
          borderRadius: computed.borderRadius,
        };
      });

      expect(boxStyles.borderLeftWidth).toBe("0px");
      expect(boxStyles.backgroundColor).not.toBe("rgba(0, 0, 0, 0)");
      expect(boxStyles.backgroundColor).not.toBe("transparent");
      expect(Number.parseFloat(boxStyles.borderRadius)).toBeGreaterThan(0);
    });
  });
}
