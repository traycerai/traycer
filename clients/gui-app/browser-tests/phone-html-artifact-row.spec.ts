import { expect, test, type Page } from "@playwright/test";

import { boxOf } from "./support/fixtures.ts";
import {
  PHONE,
  openPhoneArtifact,
  pressBack,
  reopenTile,
  showSecondArtifactBeside,
  showTile,
} from "./support/phone-artifact.ts";

// The one row an HTML artifact has on a phone, in the real phone tile around
// real sandboxed pages: what names the page, moves between pages and keeps the
// reader's place.

test.use({
  viewport: PHONE,
  hasTouch: true,
  isMobile: true,
  actionTimeout: 10_000,
});

const FIRST_PAGE = "Voice over the bot surface";

function row(page: Page) {
  return page.getByRole("toolbar", { name: "HTML artifact controls" });
}

function shownPage(page: Page) {
  return page.frameLocator('iframe[title="voice-plan"]');
}

/** A `click`: Playwright's `tap` never follows a link inside a cross-origin frame. */
async function followLink(page: Page, label: string): Promise<void> {
  await shownPage(page).getByRole("link", { name: label }).click();
}

async function moreAction(page: Page, name: string | RegExp): Promise<void> {
  await page.getByRole("button", { name: "More actions" }).tap();
  await page.getByRole("menuitem", { name }).tap();
}

/**
 * Scrolls the page to an element, and returns the place once the app has heard
 * of it. The page tells it a moment after a scroll, so what it says of an
 * earlier one, such as the zoom's own, can still be on its way.
 */
async function readFrom(page: Page, selector: string): Promise<number> {
  await page.evaluate(() => {
    window.addEventListener("message", (event) => {
      const data = event.data as {
        params?: { scroll?: { top: number } };
      } | null;
      const scroll = data?.params?.scroll;
      if (scroll !== undefined)
        document.body.dataset.pageReportedTop = String(scroll.top);
    });
  });
  const top = await shownPage(page)
    .locator(selector)
    .evaluate((element) => {
      element.scrollIntoView();
      return window.scrollY;
    });
  await expect(page.locator("body")).toHaveAttribute(
    "data-page-reported-top",
    String(top),
  );
  return top;
}

/** The artifact on its second page. */
async function openTechPlan(page: Page): Promise<void> {
  await openPhoneArtifact(page, "pages");
  await followLink(page, "Tech plan");
  await expect(row(page)).toContainText("Tech plan");
}

test("the row names the page on screen, and its Back goes to the page before", async ({
  page,
}) => {
  await openPhoneArtifact(page, "pages");
  const back = row(page).getByRole("button", { name: "Back" });
  await expect(row(page)).toContainText(FIRST_PAGE);
  // Nothing behind in history, so the first page has nowhere to go back to.
  await expect(back).toHaveCount(0);

  // The page's own title, which neither its link nor its file is called.
  await followLink(page, "Whole system");
  await expect(row(page)).toContainText("Voice layer: the whole system");
  await expect(back).toBeEnabled();
  await back.tap();
  await expect(row(page)).toContainText(FIRST_PAGE);
  await expect(back).toHaveCount(0);
});

test("the phone's Back goes to the page before, and is the app's again on the first page", async ({
  page,
}) => {
  await openTechPlan(page);
  expect(await pressBack(page)).toBe(true);
  await expect(row(page)).toContainText(FIRST_PAGE);
  expect(await pressBack(page)).toBe(false);
});

test("Home in the menu goes to the first page", async ({ page }) => {
  await openTechPlan(page);
  await moreAction(page, "Home");
  await expect(row(page)).toContainText(FIRST_PAGE);
});

test("an artifact of one page has no second row: its buttons sit in the bar that names it", async ({
  page,
}) => {
  await openPhoneArtifact(page, "page");
  const name = page.getByText("Release notes", { exact: true }).first();
  const more = page.getByRole("button", { name: "More actions" });
  await expect(more).toBeVisible();
  await expect(row(page)).toHaveCount(0);

  const nameBox = await boxOf(name);
  const moreBox = await boxOf(more);
  expect(
    Math.abs(nameBox.y + nameBox.height / 2 - (moreBox.y + moreBox.height / 2)),
  ).toBeLessThan(8);
  await expect(page.getByRole("button", { name: "Comments" })).toBeVisible();
});

test("after a look at another tab, the reader is on the same page, at the same place and size", async ({
  page,
}) => {
  await openTechPlan(page);
  await moreAction(page, "Zoom in");
  await page.keyboard.press("Escape");
  const place = await readFrom(page, "#section-9");

  await showTile(page, "page");
  await expect(row(page)).toHaveCount(0);
  await showTile(page, "pages");
  await expect(row(page)).toContainText("Tech plan");
  await expect
    .poll(() =>
      shownPage(page)
        .locator("html")
        .evaluate(() => window.scrollY),
    )
    .toBe(place);
  await page.getByRole("button", { name: "More actions" }).tap();
  await expect(
    page.getByRole("menuitem", { name: "Actual size" }),
  ).toContainText("120%");
});

test("a new tile of the artifact opens on the reader's page", async ({
  page,
}) => {
  await openTechPlan(page);
  await reopenTile(page, "pages");
  await expect(row(page)).toContainText("Tech plan");
});

test("an older version opens on the reader's page, and its name in the row opens the list", async ({
  page,
}) => {
  await openTechPlan(page);
  await moreAction(page, /^Version/);
  await page.getByRole("menuitemradio", { name: /^Version 1/ }).tap();
  const label = row(page).getByRole("button", {
    name: "HTML version history: v1 of 3",
  });
  await expect(label).toBeVisible();
  await expect(row(page)).toContainText("Tech plan");
  await label.tap();
  await expect(
    page.getByRole("menuitemradio", { name: /Latest/ }),
  ).toBeVisible();
});

test("of two artifacts side by side, the phone's Back is for the one last used", async ({
  page,
}) => {
  // An iPad, which has room for two tiles.
  await page.setViewportSize({ width: 1180, height: 820 });
  await openPhoneArtifact(page, "pages");
  await showSecondArtifactBeside(page);
  const leftRow = page
    .getByTestId("mobile-epic-tile-view")
    .getByRole("toolbar", { name: "HTML artifact controls" });
  const rightRow = page
    .getByTestId("mobile-epic-second-tile")
    .getByRole("toolbar", { name: "HTML artifact controls" });
  const rightPage = page.frameLocator('iframe[title="voice-plan-two"]');
  await expect(leftRow).toContainText(FIRST_PAGE);
  await expect(rightRow).toContainText(FIRST_PAGE);

  // A press from one page straight into the other's fires nothing in the
  // app's own document.
  await followLink(page, "Tech plan");
  await expect(leftRow).toContainText("Tech plan");
  await rightPage.getByRole("link", { name: "Core flows" }).click();
  await expect(rightRow).toContainText("Core flows");

  expect(await pressBack(page)).toBe(true);
  await expect(rightRow).toContainText(FIRST_PAGE);
  await expect(leftRow).toContainText("Tech plan");

  // Again with both on their second page, and the left one used last.
  await rightPage.getByRole("link", { name: "Core flows" }).click();
  await expect(rightRow).toContainText("Core flows");
  await shownPage(page)
    .getByRole("heading", { name: "Section 1", exact: true })
    .click();
  expect(await pressBack(page)).toBe(true);
  await expect(leftRow).toContainText(FIRST_PAGE);
  await expect(rightRow).toContainText("Core flows");
});
