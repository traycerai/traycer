import { expect, test, type Locator, type Page } from "@playwright/test";

import { boxOf, fixture, nextFrames } from "./support/fixtures.ts";

// The head of a review names the skill, who asked and who would get it, beside
// the arrows and Close. Where there is room for them they are whole, and the
// head is as high for one change as for the next, so an arrow stays under the
// pointer. The `skill-review-keyboard` fixture draws the page.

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

test("keeps its arrows and what is under it in place from one change to the next at a phone's width", async ({
  page,
}) => {
  // The first says nothing of who gets it, and the next has a chip for it.
  await openReview(page, 400, "alpha");
  const next = page.getByRole("button", { name: "Next change" });
  const files = page.getByText("SKILL.md", { exact: true });
  const places = async (name: string) => {
    await expect(page.getByRole("dialog", { name })).toBeVisible();
    await expect(files).toBeVisible();
    await nextFrames(page, 2);
    const head = page.getByRole("heading", { name }).locator("..");
    return { next: await boxOf(next), headHeight: (await boxOf(head)).height };
  };
  const first = await places("alpha");

  await next.click();

  expect(await places("bravo")).toEqual(first);
});
