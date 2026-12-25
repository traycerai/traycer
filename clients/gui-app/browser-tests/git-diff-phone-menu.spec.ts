import { expect, test } from "@playwright/test";

import { fixture, nextFrames } from "./support/fixtures.ts";
import { swipeHorizontally } from "./support/touch.ts";

// The Git Diff panel as the phone's task drawer draws it. How wide its one
// overflow menu comes out, and whether it stays on screen, are layout, so a
// real browser.

test.use({
  viewport: { width: 390, height: 844 },
  hasTouch: true,
  isMobile: true,
});

test("the phone's one Git Diff menu shows its words in full, on screen", async ({
  page,
}) => {
  await page.goto(`${fixture("mobile-swipe-split")}?shown=git-diff`);
  await expect(page.getByTestId("mobile-epic-tile-view")).toBeVisible();
  await swipeHorizontally(page, 382, 290, 400);

  await page.getByRole("button", { name: "More Git Diff actions" }).tap();
  const menu = page.getByRole("menu");
  await expect(menu.getByRole("menuitem", { name: "Refresh" })).toBeVisible();
  // The menu zooms as it opens; its own animations only, since the panel
  // behind it keeps others running.
  await menu.evaluate((node) =>
    Promise.all(node.getAnimations().map((animation) => animation.finished)),
  );
  await nextFrames(page, 2);

  // Each item's words end inside the menu, and the menu inside the screen.
  const box = await menu.evaluate((node) => {
    const words = document.createRange();
    const rights = [...node.querySelectorAll('[role="menuitem"]')].map(
      (item) => {
        words.selectNodeContents(item);
        return words.getBoundingClientRect().right;
      },
    );
    const { left, right } = node.getBoundingClientRect();
    return { left, right, wordsRight: Math.max(...rights) };
  });
  expect(box.wordsRight).toBeLessThanOrEqual(box.right);
  expect(box.left).toBeGreaterThanOrEqual(0);
  expect(box.right).toBeLessThanOrEqual(390);
});
