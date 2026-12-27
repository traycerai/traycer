import { expect, test, type Locator, type Page } from "@playwright/test";

import { boxOf, fixture, nextFrames } from "./support/fixtures.ts";

// A notice in its corner would lie over the buttons at the foot of a window, or
// of the bar of ticked rows, and take the next press. The `skill-review-keyboard`
// fixture mounts the real `SkillsPage` in a window that stands for Settings;
// with `?notices` it has the app's notices too. Each window here is low enough
// that the notice's own place is over the buttons the case is about.

const NOTICE = "Something else happened.";

interface Box {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

async function openPage(
  page: Page,
  width: number,
  height: number,
): Promise<void> {
  await page.setViewportSize({ width, height });
  await page.goto(`${fixture("skill-review-keyboard")}?notices`);
}

async function openNeedsApproval(page: Page): Promise<Locator> {
  await page.getByRole("tab", { name: /^Needs approval/ }).click();
  const waiting = page.getByRole("table", { name: "Needs approval" });
  await expect(waiting.getByRole("checkbox")).toHaveCount(4);
  return waiting;
}

/** The notice's box, once it has come to rest. */
async function noticeBox(page: Page): Promise<Box> {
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

/** Somebody else's notice, which stays, and where it stands. */
async function raise(page: Page): Promise<Box> {
  await page.evaluate(() => {
    window.dispatchEvent(new Event("raise-notice"));
  });
  return noticeBox(page);
}

function overlap(one: Box, other: Box): boolean {
  return (
    one.x < other.x + other.width &&
    other.x < one.x + one.width &&
    one.y < other.y + other.height &&
    other.y < one.y + one.height
  );
}

/** `home`, where the notice stood, lies over `control`; the notice no longer does. */
async function expectKeptOff(
  page: Page,
  home: Box,
  control: Locator,
): Promise<void> {
  expect(overlap(home, await boxOf(control))).toBe(true);
  await expect
    .poll(async () => overlap(await noticeBox(page), await boxOf(control)))
    .toBe(false);
}

/** Below 768 px the notice stands under the header, off `control` from the start. */
async function expectStaysOff(
  page: Page,
  home: Box,
  control: Locator,
): Promise<void> {
  expect(await noticeBox(page)).toEqual(home);
  expect(overlap(home, await boxOf(control))).toBe(false);
}

function expectOff(width: number) {
  return width < 768 ? expectStaysOff : expectKeptOff;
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

async function closeReview(
  page: Page,
  waiting: Locator,
  foot: Locator,
): Promise<void> {
  await page.keyboard.press("Escape");
  await expect(foot).toHaveCount(0);
  await expect(
    waiting.getByRole("button", { name: "bravo", exact: true }),
  ).toBeFocused();
}

/** Off the review and the ticks, the notice is where it was. */
async function expectHomeAgain(
  page: Page,
  home: Box,
  bar: Locator,
): Promise<void> {
  await press(page, bar.getByRole("button", { name: "Clear" }), "Enter");
  await expect(bar).toHaveCount(0);
  await expect.poll(() => noticeBox(page)).toEqual(home);
}

for (const width of [1144, 800, 400]) {
  test(`keeps a notice off the bar of ticked rows and the foot of a review, and lets it back once both are gone, at ${String(width)}`, async ({
    page,
  }) => {
    await openPage(page, width, 420);
    const waiting = await openNeedsApproval(page);
    // There before the bar and the window are.
    const home = await raise(page);

    const bar = await tickAlpha(page, waiting);
    await expectOff(width)(page, home, bar);
    const foot = await openReview(page, waiting);
    await expectOff(width)(page, home, foot);

    await closeReview(page, waiting, foot);
    await expectHomeAgain(page, home, bar);
  });
}

test("leaves a notice where it stands beside the review in a wide window, and lets it back once window and bar are gone", async ({
  page,
}) => {
  await openPage(page, 1600, 420);
  const waiting = await openNeedsApproval(page);
  const home = await raise(page);

  const foot = await openReview(page, waiting);
  expect(overlap(home, await boxOf(foot))).toBe(false);
  expect(await noticeBox(page)).toEqual(home);

  await closeReview(page, waiting, foot);
  const bar = await tickAlpha(page, waiting);
  await expectKeptOff(page, home, bar);
  await expectHomeAgain(page, home, bar);
});

test("leaves a notice where it stands while the bar is in the middle, under a short list", async ({
  page,
}) => {
  await openPage(page, 1144, 900);
  const waiting = await openNeedsApproval(page);
  const home = await raise(page);

  const bar = await tickAlpha(page, waiting);

  const under = await boxOf(bar);
  expect(under.y + under.height).toBeLessThan(900 - 160);
  expect(await noticeBox(page)).toEqual(home);
});

/** Whether the notice stands right over `bar`, by the gap the page leaves. */
async function overBar(page: Page, bar: Locator): Promise<boolean> {
  const notice = await noticeBox(page);
  const gap = (await boxOf(bar)).y - (notice.y + notice.height);
  return Math.abs(gap - 8) <= 0.5;
}

/** Whether a press at the middle of `entry` lands in its menu. */
function pressable(entry: Locator): Promise<boolean> {
  return entry.evaluate((element) => {
    const { x, y, width, height } = element.getBoundingClientRect();
    const under = document.elementFromPoint(x + width / 2, y + height / 2);
    return element.closest('[role="menu"]')?.contains(under) ?? false;
  });
}

for (const width of [800, 400]) {
  test(`keeps a notice off the menu of Set mode, which opens over the bar, and lets it back as the menu closes, at ${String(width)}`, async ({
    page,
  }) => {
    await openPage(page, width, 420);
    await press(
      page,
      page.getByRole("checkbox", { name: "Select runbook" }),
      "Space",
    );
    const bar = page.getByTestId("skills-selection-action-bar");
    await expect(bar).toBeVisible();
    const raised = await raise(page);
    if (width < 768) await expectStaysOff(page, raised, bar);
    else await expect.poll(() => overBar(page, bar)).toBe(true);
    const opener = bar.getByRole("button", { name: "Set mode" });
    // The page can scroll as the button gets the keyboard, and the bar with it.
    await opener.focus();
    const home = await noticeBox(page);
    // The open menu hides the rest of the page from a search by role.
    const above = await boxOf(opener);
    await page.keyboard.press("Enter");
    const menu = page.getByRole("menu");
    await expect(menu).toBeVisible();
    await menu.evaluate((element) =>
      Promise.all(
        element.getAnimations().map((animation) => animation.finished),
      ),
    );
    expect((await boxOf(menu)).y).toBeLessThan(above.y);

    await expectOff(width)(page, home, menu);
    const modes = await menu.getByRole("menuitem").all();
    expect(modes.length).toBeGreaterThan(1);
    for (const mode of modes)
      await expect.poll(() => pressable(mode)).toBe(true);

    await page.keyboard.press("Escape");
    await expect(menu).toHaveCount(0);
    if (width < 768) await expectStaysOff(page, raised, bar);
    else await expect.poll(() => overBar(page, bar)).toBe(true);
  });
}

for (const width of [1144, 400]) {
  test(`keeps a notice off the foot of Follow at ${String(width)}`, async ({
    page,
  }) => {
    await openPage(page, width, 480);
    const home = await raise(page);
    await press(page, page.getByRole("button", { name: "Add skill" }), "Enter");
    const dialog = page.getByRole("dialog");
    await dialog.getByLabel("From a repository").fill("acme/skills");
    await press(
      page,
      dialog.getByRole("button", { name: "Find skills" }),
      "Enter",
    );
    const foot = dialog.locator("[data-slot=dialog-footer]");
    await expect(foot.getByRole("button", { name: /^Follow/ })).toBeVisible();

    await expectOff(width)(page, home, foot);
  });
}
