import { expect, test } from "@playwright/test";

import { boxOf, fixture } from "./support/fixtures.ts";

// The foot of a review says what Decline takes back, a line for each place where
// a change counts already. With `?crowded` the `skill-review-keyboard` fixture has
// a skill that eight people changed in their own Personal: the lines keep to an
// area that scrolls, and leave room for the buttons and for what is reviewed.

for (const width of [1144, 400]) {
  test(`keeps Approve and Decline in a low window, and the text readable, under eight lines of what Decline takes back, at ${String(width)}px`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 640 });
    await page.goto(`${fixture("skill-review-keyboard")}?crowded`);
    await page.getByRole("tab", { name: /^Needs approval/ }).click();
    await page
      .getByRole("table", { name: "Needs approval" })
      .getByRole("button", { name: "crowded", exact: true })
      .click();
    const review = page.getByRole("dialog", { name: "crowded" });
    const text = review.getByRole("region", { name: "SKILL.md" });
    await expect(text).toBeVisible();

    const approve = review.getByRole("button", { name: /^Approve / });
    const decline = review.getByRole("button", { name: "Decline all" });
    for (const button of [approve, decline])
      await expect(button).toBeInViewport({ ratio: 1 });
    expect((await boxOf(text)).height).toBeGreaterThanOrEqual(110);

    const lines = review.getByText(/already counts in .* Personal\./);
    await expect(lines).toHaveCount(8);
    await expect(lines.first()).toBeInViewport({ ratio: 0.9 });
    await expect(lines.last()).not.toBeInViewport();
    await lines.last().scrollIntoViewIfNeeded();
    await expect(lines.last()).toBeInViewport({ ratio: 0.9 });

    await decline.click();
    await expect(review).toHaveCount(0);
  });
}
