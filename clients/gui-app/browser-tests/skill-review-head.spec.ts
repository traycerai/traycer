import { expect, test, type Locator, type Page } from "@playwright/test";

import { fixture, nextFrames } from "./support/fixtures.ts";

// The head of a review names the skill, who asked and who would get it, beside
// the arrows and Close. Where there is room for them they are whole. The
// `skill-review-keyboard` fixture draws the page.

async function openReview(
  page: Page,
  width: number,
  name: string,
): Promise<Locator> {
  await page.setViewportSize({ width, height: 860 });
  await page.goto(fixture("skill-review-keyboard"));
  await page.getByRole("tab", { name: /^Needs approval/ }).click();
  await page
    .getByRole("table", { name: "Needs approval" })
    .getByRole("button", { name, exact: true })
    .click();
  const review = page.getByRole("dialog", { name });
  await expect(review).toBeVisible();
  await nextFrames(page, 2);
  return review;
}

async function expectWhole(text: Locator): Promise<void> {
  await expect(text).toBeVisible();
  const { shown, needed } = await text.evaluate((element) => ({
    shown: element.clientWidth,
    needed: element.scrollWidth,
  }));
  expect(needed).toBeLessThanOrEqual(shown);
}

for (const { width, name, says } of [
  { width: 400, name: "imported-notes", says: ["Update from acme/kit"] },
  {
    width: 1144,
    name: "bravo",
    says: ["Change from Scribe", "Acme and everyone's Personal"],
  },
]) {
  test(`says ${name} and "${says.join('", "')}" in full at ${String(width)}px`, async ({
    page,
  }) => {
    const review = await openReview(page, width, name);

    await expectWhole(review.getByRole("heading", { name }));
    for (const words of says)
      await expectWhole(review.getByText(words, { exact: true }));
  });
}
