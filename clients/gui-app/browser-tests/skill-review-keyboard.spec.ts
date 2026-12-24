import { expect, test, type Locator, type Page } from "@playwright/test";

import { fixture } from "./support/fixtures.ts";

// A window that closes over Needs approval leaves the keyboard somewhere on the
// page, never on the Settings window as a whole. The real `SkillsPage` is
// mounted inside a modal window by the `skill-review-keyboard` fixture, over
// three waiting changes, listed oldest first: `alpha`, `bravo` and
// `imported-notes`.

async function openNeedsApproval(page: Page): Promise<Locator> {
  await page.goto(fixture("skill-review-keyboard"));
  await page.getByRole("tab", { name: /^Needs approval/ }).click();
  const waiting = page.getByRole("region", { name: "Needs approval" });
  await expect(waiting.getByRole("checkbox")).toHaveCount(4);
  return waiting;
}

/** The button of `name`'s row, which opens its review. */
function rowOf(waiting: Locator, name: string): Locator {
  return waiting.getByRole("button", { name: new RegExp(`\\b${name}\\b`) });
}

async function press(page: Page, control: Locator): Promise<void> {
  await expect(control).toBeEnabled();
  await control.focus();
  await page.keyboard.press("Enter");
}

async function openReview(
  page: Page,
  waiting: Locator,
  name: string,
): Promise<Locator> {
  await press(page, rowOf(waiting, name));
  const review = page.getByRole("dialog", { name });
  await expect(review).toBeVisible();
  return review;
}

test('is on Accept after "Replace & accept"', async ({ page }) => {
  const waiting = await openNeedsApproval(page);
  const accept = waiting.getByRole("button", { name: "Accept", exact: true });
  await waiting
    .getByRole("checkbox", { name: "Select imported-notes" })
    .click();

  await press(page, accept);
  await press(
    page,
    page.getByRole("button", { name: "Replace & accept", exact: true }),
  );

  await expect(rowOf(waiting, "imported-notes")).toHaveCount(0);
  await expect(accept).toBeFocused();
});

test("is on the row that opened a review closed without a decision", async ({
  page,
}) => {
  const waiting = await openNeedsApproval(page);
  const review = await openReview(page, waiting, "bravo");

  await page.keyboard.press("Escape");

  await expect(review).toHaveCount(0);
  await expect(rowOf(waiting, "bravo")).toBeFocused();
});

test("is on the review itself once it steps to the next change, and on the Needs approval tab when it closes after its first row is gone", async ({
  page,
}) => {
  const waiting = await openNeedsApproval(page);
  const review = await openReview(page, waiting, "alpha");

  await press(page, review.getByRole("button", { name: "Accept" }));

  const next = page.getByRole("dialog", { name: "bravo" });
  await expect(next).toBeVisible();
  await expect(next).toBeFocused();

  await page.keyboard.press("Escape");

  await expect(next).toHaveCount(0);
  await expect(rowOf(waiting, "alpha")).toHaveCount(0);
  await expect(
    page.getByRole("tab", { name: /^Needs approval/ }),
  ).toBeFocused();
});
