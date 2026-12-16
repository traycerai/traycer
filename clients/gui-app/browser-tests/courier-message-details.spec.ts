import { expect, test, type Locator, type Page } from "@playwright/test";

import { fixture, nextFrames } from "./support/fixtures.ts";

// The "i" on a bubble opens a card of the message's details above the line
// under the bubble. The card must keep a gutter from every screen edge, on the
// bot's bubble at the left edge and on the person's at the right, and the bot's
// "Open in Detailed view" must stay inside it; opening the card must
// not move the line it hangs from, its text must be selectable, and Escape
// must close it and give focus back to the button. All of it is layout or
// input, so a real browser.

const SHOTS_DIR = process.env.MESSAGE_DETAILS_SHOTS_DIR;
const LINE = '[data-testid="courier-bubble-line"]';
const FOCUS_DIALOG = '[data-testid="courier-focus"]';
const FOCUS_MENU = '[data-testid="courier-focus-menu"]';
const CARD = '[data-testid="courier-message-details"]';
/** The profile label `?long=1` gives the bot's turn: sixty characters, no spaces. */
const LONG_PROFILE_LABEL = "abcdefghij".repeat(6);
/** The room a card keeps from each screen edge. */
const EDGE_GUTTER_PX = 8;

interface Profile {
  readonly name: string;
  readonly width: number;
  readonly height: number;
  readonly touch: boolean;
}

const PROFILES: ReadonlyArray<Profile> = [
  { name: "desktop", width: 1280, height: 800, touch: false },
  { name: "phone", width: 390, height: 844, touch: true },
  { name: "phone", width: 360, height: 640, touch: true },
];

type Bubble = "bot" | "person";

const BUBBLE_TEXT: Readonly<Record<Bubble, string>> = {
  bot: "The deploy is done and every check passed.",
  person: "Please check the deploy and tell me when it is done.",
};

/** The shots kept for review: the bot's at 1280 and 360, the person's at 360. */
function shotWanted(bubble: Bubble, width: number): boolean {
  return bubble === "bot" ? width !== 390 : width === 360;
}

async function box(target: Locator) {
  const found = await target.boundingBox();
  if (found === null) throw new Error("the element has no box");
  return found;
}

/** Reaches the button as a person does: hover on a desktop, a tap on a phone. */
async function reachButton(
  page: Page,
  profile: Profile,
  bubble: Bubble,
  longLabel: boolean,
): Promise<Locator> {
  await page.goto(
    `${fixture("courier-message-details")}?bubble=${bubble}${longLabel ? "&long=1" : ""}`,
  );
  const text = page.getByText(BUBBLE_TEXT[bubble]);
  await expect(text).toBeVisible();
  if (profile.touch) {
    await text.tap();
    const row = page
      .locator(FOCUS_MENU)
      .getByRole("menuitem", { name: "Message details" });
    await expect(row).toBeVisible();
    await nextFrames(page, 14);
    return row;
  }
  await text.hover();
  const button = page.getByRole("button", { name: "Message details" });
  await expect(button).toBeVisible();
  await nextFrames(page, 3);
  return button;
}

/** Opens the card from the button as a person does: a click or a tap. */
async function openCardBy(
  page: Page,
  profile: Profile,
  button: Locator,
): Promise<Locator> {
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

async function openCard(
  page: Page,
  profile: Profile,
  bubble: Bubble,
  longLabel: boolean,
): Promise<Locator> {
  const button = await reachButton(page, profile, bubble, longLabel);
  return openCardBy(page, profile, button);
}

for (const profile of PROFILES) {
  test.describe(`${profile.name} ${String(profile.width)}x${String(profile.height)}`, () => {
    test.use({
      viewport: { width: profile.width, height: profile.height },
      isMobile: profile.touch,
      hasTouch: profile.touch,
      deviceScaleFactor: 1,
    });

    for (const bubble of ["bot", "person"] as const) {
      test(`the open card on the ${bubble}'s bubble keeps its gutter from every screen edge`, async ({
        page,
      }) => {
        const card = await openCard(page, profile, bubble, false);
        if (SHOTS_DIR !== undefined && shotWanted(bubble, profile.width)) {
          await page.screenshot({
            path: `${SHOTS_DIR}/message-details-${bubble}-${String(profile.width)}.png`,
          });
        }

        const found = await box(card);
        expect(found.x).toBeGreaterThanOrEqual(EDGE_GUTTER_PX);
        expect(found.y).toBeGreaterThanOrEqual(EDGE_GUTTER_PX);
        expect(found.x + found.width).toBeLessThanOrEqual(
          profile.width - EDGE_GUTTER_PX,
        );
        expect(found.y + found.height).toBeLessThanOrEqual(
          profile.height - EDGE_GUTTER_PX,
        );
      });
    }

    test("Open in Detailed view stays visible inside the bot's card", async ({
      page,
    }) => {
      const card = await openCard(page, profile, "bot", false);

      const open = card.getByRole("button", { name: "Open in Detailed view" });
      await expect(open).toBeVisible();
      const inner = await box(open);
      const outer = await box(card);
      expect(inner.x).toBeGreaterThanOrEqual(outer.x);
      expect(inner.y).toBeGreaterThanOrEqual(outer.y);
      expect(inner.x + inner.width).toBeLessThanOrEqual(outer.x + outer.width);
      expect(inner.y + inner.height).toBeLessThanOrEqual(
        outer.y + outer.height,
      );
    });

    test("opening the card does not move the bubble's line", async ({
      page,
    }) => {
      const button = await reachButton(page, profile, "bot", false);
      const container = page.locator(profile.touch ? FOCUS_MENU : LINE);
      const before = await box(container);

      if (profile.touch) {
        await button.tap();
      } else {
        await button.click();
      }
      await expect(page.locator(CARD)).toBeVisible();
      await nextFrames(page, 3);

      expect(await box(container)).toEqual(before);
    });

    test("the model's name in the card can be selected", async ({ page }) => {
      const card = await openCard(page, profile, "bot", false);

      // A triple-click through the mouse, which a touch context still accepts
      // in Playwright: a programmatic touch gesture does not select reliably.
      await card.getByText("Opus 5").click({ clickCount: 3 });

      const selected = await page.evaluate(
        () => window.getSelection()?.toString() ?? "",
      );
      expect(selected).toContain("Opus 5");
    });

    test("a profile label too long for its row wraps inside the card", async ({
      page,
    }) => {
      const card = await openCard(page, profile, "bot", true);

      const scrollRegion = card.locator(":scope > div > div").first();
      const overflow = await scrollRegion.evaluate((node) => ({
        scrollWidth: node.scrollWidth,
        clientWidth: node.clientWidth,
      }));
      expect(overflow.scrollWidth).toBeLessThanOrEqual(overflow.clientWidth);
      const value = await box(card.getByText(LONG_PROFILE_LABEL));
      const outer = await box(card);
      expect(value.x).toBeGreaterThanOrEqual(outer.x);
      expect(value.x + value.width).toBeLessThanOrEqual(outer.x + outer.width);
    });

    test("Escape closes the card", async ({ page }) => {
      await openCard(page, profile, "bot", false);

      await page.keyboard.press("Escape");

      await expect(page.locator(CARD)).toHaveCount(0);
    });

    if (profile.touch) {
      test("Escape closes the card and the overlay and returns focus to the bubble when a key opened the card", async ({
        page,
      }) => {
        const button = await reachButton(page, profile, "bot", false);
        await button.focus();
        await page.keyboard.press("Enter");
        await expect(page.locator(CARD)).toBeVisible();

        await page.keyboard.press("Escape");

        await expect(page.locator(CARD)).toHaveCount(0);
        await expect(page.locator(FOCUS_DIALOG)).toHaveCount(0);
        await expect(
          page.locator("[data-courier-bubble]").first(),
        ).toBeFocused();
      });

      test("Escape closes the card and the overlay and returns focus to the bubble when a tap opened the card", async ({
        page,
      }) => {
        const button = await reachButton(page, profile, "bot", false);
        await openCardBy(page, profile, button);

        await page.keyboard.press("Escape");

        await expect(page.locator(CARD)).toHaveCount(0);
        await expect(page.locator(FOCUS_DIALOG)).toHaveCount(0);
        await expect(
          page.locator("[data-courier-bubble]").first(),
        ).toBeFocused();
      });
    } else {
      test("Escape gives focus back to the Message details button when a key opened the card", async ({
        page,
      }) => {
        const button = await reachButton(page, profile, "bot", false);
        await button.focus();
        await page.keyboard.press("Enter");
        await expect(page.locator(CARD)).toBeVisible();

        await page.keyboard.press("Escape");

        await expect(page.locator(CARD)).toHaveCount(0);
        await expect(button).toBeFocused();
      });

      test("Escape does not put focus on the Message details button when the mouse opened the card", async ({
        page,
      }) => {
        await openCard(page, profile, "bot", false);

        await page.keyboard.press("Escape");

        await expect(page.locator(CARD)).toHaveCount(0);
        await expect(
          page.getByRole("button", { name: "Message details" }),
        ).not.toBeFocused();
      });
    }
  });
}
