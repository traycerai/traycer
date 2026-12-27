import { expect, test, type Locator, type Page } from "@playwright/test";

import { boxOf, fixture, nextFrames } from "./support/fixtures.ts";

// A notice in its corner would lie over the buttons at the foot of a review, or
// of the bar of ticked rows, and take the next press. The `skill-review-keyboard`
// fixture mounts the real `SkillsPage` in a window that stands for Settings;
// with `?notices` it has the app's notices too.

const NOTICE = "Something else happened.";

async function openNeedsApproval(page: Page, width: number): Promise<Locator> {
  await page.setViewportSize({ width, height: 800 });
  await page.goto(`${fixture("skill-review-keyboard")}?notices`);
  await page.getByRole("tab", { name: /^Needs approval/ }).click();
  const waiting = page.getByRole("table", { name: "Needs approval" });
  await expect(waiting.getByRole("checkbox")).toHaveCount(4);
  return waiting;
}

/** Somebody else's notice, which stays. */
async function raise(page: Page): Promise<void> {
  await page.evaluate(() => {
    window.dispatchEvent(new Event("raise-notice"));
  });
}

/** The notice's box, once it has come to rest. */
async function noticeBox(page: Page) {
  const notice = page.locator("[data-sonner-toast]", { hasText: NOTICE });
  await expect(notice).toBeVisible();
  let box = await boxOf(notice);
  await expect
    .poll(async () => {
      await nextFrames(page, 15);
      const next = await boxOf(notice);
      const still = next.x === box.x && next.y === box.y;
      box = next;
      return still;
    })
    .toBe(true);
  return box;
}

/** Whether the notice, once at rest, lies over any of `control`. */
async function liesOver(page: Page, control: Locator): Promise<boolean> {
  const notice = await noticeBox(page);
  const under = await boxOf(control);
  return (
    notice.x < under.x + under.width &&
    under.x < notice.x + notice.width &&
    notice.y < under.y + under.height &&
    under.y < notice.y + notice.height
  );
}

/** By the keyboard, which a notice over the control does not stop. */
async function press(page: Page, control: Locator, key: string): Promise<void> {
  await control.focus();
  await page.keyboard.press(key);
}

async function tickAlpha(page: Page, waiting: Locator): Promise<Locator> {
  await press(
    page,
    waiting.getByRole("checkbox", { name: "Select alpha" }),
    "Space",
  );
  const bar = page.getByTestId("skills-selection-action-bar");
  await expect(bar).toBeVisible();
  return bar;
}

async function openReview(page: Page, waiting: Locator): Promise<Locator> {
  await press(
    page,
    waiting.getByRole("button", { name: "bravo", exact: true }),
    "Enter",
  );
  const foot = page
    .getByRole("dialog", { name: "bravo" })
    .locator("[data-slot=dialog-footer]");
  await expect(foot).toBeVisible();
  return foot;
}

for (const width of [1144, 760, 400]) {
  test(`keeps a notice off the bar of ticked rows and the foot of a review, and lets it back once both are gone, at ${String(width)}`, async ({
    page,
  }) => {
    const waiting = await openNeedsApproval(page, width);
    // There before the bar and the window are.
    await raise(page);
    const home = await noticeBox(page);

    const bar = await tickAlpha(page, waiting);
    await expect.poll(() => liesOver(page, bar)).toBe(false);
    const foot = await openReview(page, waiting);
    await expect.poll(() => liesOver(page, foot)).toBe(false);

    await page.keyboard.press("Escape");
    await expect(foot).toHaveCount(0);
    await press(page, bar.getByRole("button", { name: "Clear" }), "Enter");
    await expect(bar).toHaveCount(0);
    await expect.poll(() => noticeBox(page)).toEqual(home);
  });
}

test("leaves a notice where it stands beside the review in a wide window, and lets it back once window and bar are gone", async ({
  page,
}) => {
  const waiting = await openNeedsApproval(page, 1600);
  await raise(page);
  const home = await noticeBox(page);

  const foot = await openReview(page, waiting);
  expect(await liesOver(page, foot)).toBe(false);
  expect(await noticeBox(page)).toEqual(home);

  await page.keyboard.press("Escape");
  await expect(foot).toHaveCount(0);
  const bar = await tickAlpha(page, waiting);
  await expect.poll(() => liesOver(page, bar)).toBe(false);
  await press(page, bar.getByRole("button", { name: "Clear" }), "Enter");
  await expect.poll(() => noticeBox(page)).toEqual(home);
});
