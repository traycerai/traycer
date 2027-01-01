import { expect, test, type Locator, type Page } from "@playwright/test";
import {
  expectFixtureMessageButtonsPosition,
  fixture,
  nextFrames,
  pinFixtureDate,
} from "./support/fixtures.ts";
import { capsuleOf, groupOf } from "./support/courier-bubble-line.ts";

test.beforeEach(async ({ page }) => {
  await pinFixtureDate(page);
});

async function openWidths(page: Page, width: number): Promise<void> {
  await page.goto(
    `${fixture("courier-bubble-line-room")}?scene=widths&width=${String(width)}&messageButtons=beside`,
  );
  await page.waitForFunction(
    () => window.__courierBubbleLineRoom?.ready === true,
  );
  await expectFixtureMessageButtonsPosition(page, "beside");
  await expect(page.locator("[data-courier-bubble]").first()).toBeVisible();
  await nextFrames(page, 8);
}

async function bubbleOf(
  page: Page,
  text: string,
): Promise<{ group: Locator; bubble: Locator; line: Locator }> {
  const group = groupOf(page, text);
  const bubble = group
    .locator("[data-courier-bubble], [data-courier-bubble-box]")
    .first();
  await bubble.scrollIntoViewIfNeeded();
  await expect(bubble).toBeVisible();
  return { group, bubble, line: capsuleOf(group) };
}

test.describe("touch bubble widths", () => {
  test.use({
    viewport: { width: 390, height: 844 },
    hasTouch: true,
    isMobile: true,
  });

  test("bot spans its column, person stays at 86%, and actions open only in the touch overlay", async ({
    page,
  }) => {
    await openWidths(page, 390);
    const sizes = await page.evaluate(() => {
      const bot = Array.from(
        document.querySelectorAll("[data-courier-bubble]"),
      ).find((node) => node.textContent.includes("Done as a rule:"));
      const person = Array.from(
        document.querySelectorAll("[data-courier-bubble-box]"),
      ).find((node) => node.textContent.startsWith("btw its better"));
      if (bot === undefined || person === undefined)
        throw new Error("expected message bubbles");
      const botColumn =
        bot
          .closest(".group\\/courier-bubble")
          ?.querySelector(":scope > div > div.relative") ?? null;
      const column = person.closest(".group\\/courier-bubble");
      if (botColumn === null || column === null)
        throw new Error("expected message columns");
      return {
        bot:
          bot.getBoundingClientRect().width /
          botColumn.getBoundingClientRect().width,
        person:
          person.getBoundingClientRect().width /
          column.getBoundingClientRect().width,
      };
    });
    expect(Math.abs(sizes.bot - 1)).toBeLessThanOrEqual(0.01);
    expect(Math.abs(sizes.person - 0.86)).toBeLessThan(0.02);
    const bot = await bubbleOf(page, "block:w-long-bot");
    await bot.bubble.tap();
    await expect(
      page.getByRole("dialog", { name: "Message actions" }),
    ).toBeVisible();
    await expect(bot.line).toHaveCount(0);
  });
});

test.describe("tablet touch bubble widths", () => {
  test.use({
    viewport: { width: 820, height: 1180 },
    hasTouch: true,
    isMobile: true,
  });

  test("a tap opens the touch overlay without a desktop action strip", async ({
    page,
  }) => {
    await openWidths(page, 820);
    const subject = await bubbleOf(page, "block:w-long-bot");
    await subject.bubble.tap();
    await expect(
      page.getByRole("dialog", { name: "Message actions" }),
    ).toBeVisible();
    await expect(subject.line).toHaveCount(0);
  });
});
