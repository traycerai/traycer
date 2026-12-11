import { expect, test, type Locator, type Page } from "@playwright/test";

import { fixture, nextFrames } from "./support/fixtures.ts";

// The "i" on a bot's bubble opens a card of the turn's details above the line
// under the bubble. The card must sit wholly inside the screen, opening it
// must not move the line it hangs from, its text must be selectable, and
// Escape must close it. All four are layout or input, so a real browser.

const SHOTS_DIR = process.env.MESSAGE_DETAILS_SHOTS_DIR;
const LINE = '[data-testid="courier-bubble-line"]';
const CARD = '[data-testid="courier-message-details"]';

interface Profile {
  readonly name: string;
  readonly width: number;
  readonly height: number;
  readonly touch: boolean;
}

const PROFILES: ReadonlyArray<Profile> = [
  { name: "desktop", width: 1280, height: 800, touch: false },
  { name: "phone", width: 390, height: 844, touch: true },
];

async function box(target: Locator) {
  const found = await target.boundingBox();
  if (found === null) throw new Error("the element has no box");
  return found;
}

/** Reaches the button as a person does: hover on a desktop, a tap on a phone. */
async function reachButton(page: Page, profile: Profile): Promise<Locator> {
  await page.goto(fixture("courier-message-details"));
  const text = page.getByText("The deploy is done and every check passed.");
  await expect(text).toBeVisible();
  if (profile.touch) {
    await text.tap();
  } else {
    await text.hover();
  }
  const button = page.getByRole("button", { name: "Message details" });
  await expect(button).toBeVisible();
  await nextFrames(page, 3);
  return button;
}

async function openCard(page: Page, profile: Profile): Promise<Locator> {
  const button = await reachButton(page, profile);
  if (profile.touch) {
    await button.tap();
  } else {
    await button.click();
  }
  const card = page.locator(CARD);
  await expect(card).toBeVisible();
  await nextFrames(page, 3);
  return card;
}

for (const profile of PROFILES) {
  test.describe(`${profile.name} ${String(profile.width)}x${String(profile.height)}`, () => {
    test.use({
      viewport: { width: profile.width, height: profile.height },
      isMobile: profile.touch,
      hasTouch: profile.touch,
      deviceScaleFactor: 1,
    });

    test("the open card is wholly inside the screen", async ({ page }) => {
      const card = await openCard(page, profile);
      if (SHOTS_DIR !== undefined) {
        await page.screenshot({
          path: `${SHOTS_DIR}/message-details-${profile.name}-${String(profile.width)}.png`,
        });
      }

      const found = await box(card);
      expect(found.x).toBeGreaterThanOrEqual(0);
      expect(found.y).toBeGreaterThanOrEqual(0);
      expect(found.x + found.width).toBeLessThanOrEqual(profile.width);
      expect(found.y + found.height).toBeLessThanOrEqual(profile.height);
    });

    test("opening the card does not move the bubble's line", async ({
      page,
    }) => {
      // On a phone the line closes once the card opens: the tooltip around the
      // button writes data-state="closed" over the popover's "open", so the
      // line's open-menu rule never matches. Remove this when that is fixed.
      test.fail(
        profile.touch,
        "the phone's line collapses while the card is open",
      );
      const button = await reachButton(page, profile);
      const before = await box(page.locator(LINE));

      if (profile.touch) {
        await button.tap();
      } else {
        await button.click();
      }
      await expect(page.locator(CARD)).toBeVisible();
      await nextFrames(page, 3);

      expect(await box(page.locator(LINE))).toEqual(before);
    });

    test("the model's name in the card can be selected", async ({ page }) => {
      const card = await openCard(page, profile);

      const userSelect = await card
        .getByText("Opus 5")
        .evaluate((node) => getComputedStyle(node).userSelect);
      expect(userSelect).not.toBe("none");
    });

    test("Escape closes the card", async ({ page }) => {
      await openCard(page, profile);

      await page.keyboard.press("Escape");

      await expect(page.locator(CARD)).toHaveCount(0);
    });
  });
}
