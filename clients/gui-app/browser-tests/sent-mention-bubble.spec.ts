import { expect, test, type Locator, type Page } from "@playwright/test";

import {
  ANY_BUBBLE_IN_GROUP,
  SCROLLER,
  boxOf,
  groupOf,
} from "./support/courier-bubble-line.ts";
import { fixture, nextFrames } from "./support/fixtures.ts";

// A mention in a person's message, on the real courier bubble (fixture
// `src/__tests__/browser/courier-bubble-line-room.tsx` with `?scene=side&mention=1`):
// a tap on its chip selects no message (on a phone no strip shows in the
// conversation's touch layer), a key still reaches it with a visible ring, and
// a key reaching a mention under "Show more" shows the whole message.

const CHIP = '[data-composer-chip="mention"]';
const TOUCH_STRIP =
  '[data-testid="courier-touch-layer"] [data-testid="courier-bubble-line"]';

async function openSide(page: Page): Promise<void> {
  await page.goto(
    `${fixture("courier-bubble-line-room")}?scene=side&mention=1`,
  );
  await page.waitForFunction(
    () => window.__courierBubbleLineRoom?.ready === true,
  );
  await expect(page.locator("[data-courier-bubble]").first()).toBeVisible();
  await nextFrames(page, 10);
  await page
    .locator(SCROLLER)
    .evaluate((el) => el.scrollTo({ top: el.scrollHeight }));
  await nextFrames(page, 10);
}

function isChipFocused(page: Page): Promise<boolean> {
  return page.evaluate(
    (selector) => (document.activeElement?.closest(selector) ?? null) !== null,
    CHIP,
  );
}

/** From the bubble, Tab presses reach the chip. */
async function tabToChip(page: Page, bubble: Locator): Promise<void> {
  await bubble.focus();
  for (let press = 0; press < 12; press += 1) {
    await page.keyboard.press("Tab");
    if (await isChipFocused(page)) return;
  }
  throw new Error("Tab did not reach the chip within 12 presses");
}

test.describe("phone 390x844", () => {
  test.use({
    viewport: { width: 390, height: 844 },
    isMobile: true,
    hasTouch: true,
  });

  test("a tap on a mention's chip focuses nothing and selects no message, and a key still reaches it with a ring", async ({
    page,
  }) => {
    await openSide(page);
    const group = groupOf(page, "Mention short:");
    const bubble = group.locator(ANY_BUBBLE_IN_GROUP).first();
    const chip = group.locator(CHIP);
    const before = await boxOf(bubble);

    await chip.tap();
    await nextFrames(page, 10);

    expect(await isChipFocused(page)).toBe(false);
    expect(await boxOf(bubble)).toEqual(before);
    await expect(page.locator(TOUCH_STRIP)).toHaveCount(0);
    await expect(group).not.toHaveAttribute("data-courier-selected", "");

    await tabToChip(page, bubble);
    expect(await chip.evaluate((el) => el.matches(":focus-visible"))).toBe(
      true,
    );
    expect(
      await chip.evaluate((el) => getComputedStyle(el).boxShadow),
    ).not.toBe("none");
  });
});

test.describe("desktop 1280x900", () => {
  test.use({ viewport: { width: 1280, height: 900 } });

  test("Tab onto a mention under Show more shows the whole message and scrolls nothing inside it", async ({
    page,
  }) => {
    await openSide(page);
    const group = groupOf(page, "Mention long:");
    const bubble = group.locator(ANY_BUBBLE_IN_GROUP).first();
    const chip = group.locator(CHIP);
    await expect(
      group.getByRole("button", { name: "Show more" }),
    ).toBeVisible();
    // The mention is below the fold: something around it is clamped.
    expect(
      await chip.evaluate((el) => {
        const group = el.closest(".group\\/courier-bubble");
        for (
          let at = el.parentElement;
          at !== null && at !== group;
          at = at.parentElement
        ) {
          if (
            getComputedStyle(at).overflowY !== "visible" &&
            at.scrollHeight > at.clientHeight + 1
          ) {
            return true;
          }
        }
        return false;
      }),
    ).toBe(true);

    await tabToChip(page, bubble);

    await expect(
      group.getByRole("button", { name: "Show less" }),
    ).toHaveAttribute("aria-expanded", "true");
    expect(
      await chip.evaluate((el) => {
        // Inside the message, not the list that scrolls around it.
        const group = el.closest(".group\\/courier-bubble");
        const tops: number[] = [];
        for (
          let at = el.parentElement;
          at !== null && at !== group;
          at = at.parentElement
        ) {
          tops.push(at.scrollTop);
        }
        return tops.every((top) => top === 0);
      }),
    ).toBe(true);
  });
});
