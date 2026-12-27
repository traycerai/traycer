import { expect, test, type Locator, type Page } from "@playwright/test";

import { boxOf, fixture, waitForFiniteAnimations } from "./support/fixtures.ts";

// A skill that eight people changed in their own Personal, which the
// `skill-review-keyboard` fixture has with `?crowded`, gives its review a tab for
// each author and a line in the foot for each place where Decline takes a
// change back. Both scroll in areas of their own, and leave room for the
// buttons and for what is reviewed.

async function openCrowded(
  page: Page,
  window: { readonly width: number; readonly height: number },
  names: "" | "=long",
): Promise<Locator> {
  await page.setViewportSize(window);
  await page.goto(`${fixture("skill-review-keyboard")}?crowded${names}`);
  await page.getByRole("tab", { name: /^Needs approval/ }).click();
  await page
    .getByRole("table", { name: "Needs approval" })
    .getByRole("button", { name: "crowded", exact: true })
    .click();
  const review = page.getByRole("dialog", { name: "crowded" });
  await expect(review.getByRole("region", { name: "SKILL.md" })).toBeAttached();
  await waitForFiniteAnimations(page);
  return review;
}

for (const width of [1144, 400]) {
  test(`keeps Approve and Decline in a low window, and the text readable, under eight lines of what Decline takes back, at ${String(width)}px`, async ({
    page,
  }) => {
    const review = await openCrowded(page, { width, height: 640 }, "");
    const text = review.getByRole("region", { name: "SKILL.md" });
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

test("keeps Approve and Decline in the smallest window under eight tabs of long names, and the open tab in view as the arrow keys walk them", async ({
  page,
}) => {
  const review = await openCrowded(page, { width: 400, height: 400 }, "=long");
  const approve = review.getByRole("button", { name: /^Approve / });
  const decline = review.getByRole("button", { name: "Decline all" });
  for (const button of [approve, decline])
    await expect(button).toBeInViewport({ ratio: 1 });

  const tabs = review.getByRole("tab");
  await expect(tabs).toHaveCount(8);
  await expect(tabs.first()).toBeInViewport({ ratio: 1 });
  await expect(tabs.last()).not.toBeInViewport();
  await tabs.first().focus();
  await page.keyboard.press("ArrowLeft");
  await expect(tabs.last()).toHaveAttribute("aria-selected", "true");
  await expect(tabs.last()).toBeInViewport({ ratio: 1 });

  await expect(approve).toHaveAccessibleName(/^Approve Hana's bot/);
  await expect(approve).toBeInViewport({ ratio: 1 });
  await decline.click();
  await expect(review).toHaveCount(0);
});

test("brings the tab into view that a review opens on", async ({ page }) => {
  const review = await openCrowded(page, { width: 400, height: 400 }, "=long");
  await page.keyboard.press("Escape");
  await expect(review).toHaveCount(0);

  await page.evaluate(() => {
    window.dispatchEvent(new Event("ask-crowded-last"));
  });

  const open = review.getByRole("tab", { selected: true });
  await expect(open).toHaveAccessibleName(/^Hana's bot/);
  await waitForFiniteAnimations(page);
  await expect(open).toBeInViewport({ ratio: 1 });
});
