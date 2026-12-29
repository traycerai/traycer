import { expect, test, type Page, type TestInfo } from "@playwright/test";

import {
  PHONE,
  openPhoneArtifact,
  openPhoneChat,
} from "./support/phone-artifact.ts";

// Back on an artifact opened from a chat on a phone returns to that chat, where
// it was scrolled to: the real phone tile and bar, sandboxed pages, open path
// and app history around a stand-in transcript.

test.use({ hasTouch: true, isMobile: true, actionTimeout: 10_000 });

const FIRST_PAGE = "Voice over the bot surface";
const CHAT_SCROLL_TOP = 480;

const SCREENS = [
  { name: "a phone held upright", slug: "phone", size: PHONE },
  {
    name: "the open iPhone Duo held upright",
    slug: "duo",
    size: { width: 669, height: 951 },
  },
];

function row(page: Page) {
  return page.getByRole("toolbar", { name: "HTML artifact controls" });
}

function backButton(page: Page) {
  return page.getByRole("button", { name: "Back", exact: true });
}

function chat(page: Page) {
  return page.getByTestId("chat-scroller");
}

/** Scrolls the chat part of the way down, then opens an artifact from it. */
async function openFromChat(page: Page, name: string): Promise<void> {
  await openPhoneChat(page);
  await chat(page).evaluate((element, top) => {
    element.scrollTop = top;
    // Told apart from a chat mounted again.
    element.dataset.firstMount = "true";
  }, CHAT_SCROLL_TOP);
  await page.getByRole("button", { name: `Open ${name}` }).tap();
  await expect(page.locator(`iframe[title="${name}"]`)).toBeVisible();
  await expect(chat(page)).toBeHidden();
}

async function expectChatAsItWas(page: Page): Promise<void> {
  await expect(chat(page)).toBeVisible();
  await expect(chat(page)).toHaveAttribute("data-first-mount", "true");
  await expect
    .poll(() => chat(page).evaluate((element) => element.scrollTop))
    .toBe(CHAT_SCROLL_TOP);
}

async function shoot(
  page: Page,
  testInfo: TestInfo,
  name: string,
): Promise<void> {
  await page.screenshot({ path: testInfo.outputPath(`${name}.png`) });
}

for (const screen of SCREENS) {
  test.describe(screen.name, () => {
    test.use({ viewport: screen.size });

    test("Back on an artifact's first page returns to the chat", async ({
      page,
    }, testInfo) => {
      await openFromChat(page, "voice-plan");
      await expect(row(page)).toContainText(FIRST_PAGE);
      await shoot(page, testInfo, `${screen.slug}-first-page`);

      await row(page).getByRole("button", { name: "Back" }).tap();

      await expectChatAsItWas(page);
    });

    test("Back goes to the page before, then to the chat", async ({
      page,
    }, testInfo) => {
      await openFromChat(page, "voice-plan");
      // A `click`: Playwright's `tap` never follows a link inside a
      // cross-origin frame.
      await page
        .frameLocator('iframe[title="voice-plan"]')
        .getByRole("link", { name: "Tech plan" })
        .click();
      await expect(row(page)).toContainText("Tech plan");
      await shoot(page, testInfo, `${screen.slug}-later-page`);

      await backButton(page).tap();
      await expect(row(page)).toContainText(FIRST_PAGE);
      await expect(chat(page)).toBeHidden();
      await backButton(page).tap();

      await expectChatAsItWas(page);
    });

    test("an artifact of one page has Back at the start of the tile's bar", async ({
      page,
    }, testInfo) => {
      await openFromChat(page, "Release notes");
      await expect(row(page)).toHaveCount(0);
      await expect(backButton(page)).toBeVisible();
      const name = page.getByText("Release notes", { exact: true }).first();
      const [back, label] = await Promise.all([
        backButton(page).boundingBox(),
        name.boundingBox(),
      ]);
      if (back === null || label === null) throw new Error("bar not drawn");
      expect(back.x + back.width).toBeLessThanOrEqual(label.x);
      expect(
        Math.abs(back.y + back.height / 2 - (label.y + label.height / 2)),
      ).toBeLessThan(8);
      await shoot(page, testInfo, `${screen.slug}-one-page`);

      await backButton(page).tap();

      await expectChatAsItWas(page);
    });

    test("an artifact with no history behind has no Back on its first page", async ({
      page,
    }, testInfo) => {
      await openPhoneArtifact(page, "pages");
      await expect(row(page)).toContainText(FIRST_PAGE);
      await expect(backButton(page)).toHaveCount(0);
      await shoot(page, testInfo, `${screen.slug}-no-history`);
    });
  });
}
