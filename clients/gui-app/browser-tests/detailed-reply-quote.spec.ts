import { expect, test, type Locator } from "@playwright/test";
import { fixture, nextFrames } from "./support/fixtures.ts";

const SCROLLER = '[data-testid="chat-messages-scroll"]';
const LONG_ROW = '[data-message-id="message-4"]';
const SHORT_ROW = '[data-message-id="message-6"]';
const QUOTE = '[data-testid="courier-bubble-quote"]';
const OWN_WORDS = "Move Wednesday to Thursday, the support team is away.";

async function intersectsViewport(locator: Locator): Promise<boolean> {
  return locator.evaluate((node) => {
    const box = node.getBoundingClientRect();
    return (
      box.bottom > 0 &&
      box.top < window.innerHeight &&
      box.right > 0 &&
      box.left < window.innerWidth
    );
  });
}

async function intersectsScroller(locator: Locator): Promise<boolean> {
  return locator.evaluate((node) => {
    const scroller = node.closest('[data-testid="chat-messages-scroll"]');
    if (scroller === null) throw new Error("the scroller is missing");
    const box = node.getBoundingClientRect();
    const viewport = scroller.getBoundingClientRect();
    return (
      box.bottom > viewport.top &&
      box.top < viewport.bottom &&
      box.right > viewport.left &&
      box.left < viewport.right
    );
  });
}

for (const device of [
  {
    name: "desktop mouse",
    viewport: { width: 1280, height: 900 },
    hasTouch: false,
    isMobile: false,
  },
  {
    name: "phone tap",
    viewport: { width: 390, height: 844 },
    hasTouch: true,
    isMobile: true,
  },
]) {
  test.describe(`Detailed reply quote on ${device.name}`, () => {
    test.use({
      viewport: device.viewport,
      hasTouch: device.hasTouch,
      isMobile: device.isMobile,
    });

    test("shows one line and lands on the quoted send", async ({ page }) => {
      await page.goto(
        `${fixture("courier-quote-jump")}?view=detailed&replies=1`,
      );
      await page.waitForFunction(() => window.__quoteJumpProbe?.ready === true);
      const scroller = page.locator(SCROLLER);
      const longRow = scroller.locator(LONG_ROW);
      await expect(longRow).toBeVisible();
      await longRow.scrollIntoViewIfNeeded();
      await nextFrames(page, 3);

      const longQuote = longRow.locator(QUOTE).first();
      const shortQuote = scroller.locator(SHORT_ROW).locator(QUOTE).first();
      await expect(longQuote).toBeVisible();
      await expect(shortQuote).toHaveCount(1);
      await expect(longQuote).not.toContainText("Tuesday");
      await expect(longRow).toContainText(OWN_WORDS);
      await expect(
        longRow.getByRole("button", { name: "Show more" }),
      ).toHaveCount(0);
      expect(await intersectsViewport(longRow.getByText(OWN_WORDS))).toBe(true);

      const longQuoteHeight = await longQuote.evaluate((quote) => {
        const line = Array.from(
          quote.querySelectorAll<HTMLElement>(".truncate"),
        ).find((element) =>
          element.textContent.includes(
            "The rollout plan for the new inbox is ready",
          ),
        );
        if (line === undefined) throw new Error("the quote line is missing");
        const lineHeight = Number.parseFloat(getComputedStyle(line).lineHeight);
        return {
          quote: quote.getBoundingClientRect().height,
          line: line.getBoundingClientRect().height,
          lineHeight,
        };
      });
      const shortQuoteHeight = await shortQuote.evaluate(
        (quote) => quote.getBoundingClientRect().height,
      );
      expect(Number.isFinite(longQuoteHeight.lineHeight)).toBe(true);
      expect(longQuoteHeight.line).toBeLessThanOrEqual(
        longQuoteHeight.lineHeight * 1.25,
      );
      expect(longQuoteHeight.quote).toBeCloseTo(shortQuoteHeight, 0);

      const original = scroller.locator('[data-block-id="send-long"]');
      await expect(original).toHaveCount(1);
      const originalVisible = await original.evaluate((node) => {
        const target = node.getBoundingClientRect();
        const viewport = node
          .closest('[data-testid="chat-messages-scroll"]')
          ?.getBoundingClientRect();
        if (viewport === undefined) throw new Error("the scroller has no box");
        return (
          target.bottom > viewport.top &&
          target.top < viewport.bottom &&
          target.right > viewport.left &&
          target.left < viewport.right
        );
      });
      expect(originalVisible).toBe(false);

      if (device.hasTouch) {
        await longQuote.tap();
      } else {
        await longQuote.click();
      }

      const highlighted = scroller.locator(
        '[data-navigation-highlighted="true"]',
      );
      await expect(highlighted).toHaveCount(1);
      await expect(highlighted).toHaveAttribute("data-block-id", "send-long");
      expect(await intersectsScroller(highlighted)).toBe(true);
      await expect
        .poll(() =>
          page.evaluate(
            () => window.__quoteJumpProbe?.outcomes().at(-1)?.outcome,
          ),
        )
        .toBe("landed");
    });
  });
}
