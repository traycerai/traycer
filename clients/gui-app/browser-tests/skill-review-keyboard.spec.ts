import { expect, test, type Locator, type Page } from "@playwright/test";

import { centreOf, fixture, nextFrames } from "./support/fixtures.ts";

// A window that closes over Needs approval leaves the keyboard somewhere on the
// page, never on the Settings window as a whole. The real `SkillsPage` is
// mounted inside a modal window by the `skill-review-keyboard` fixture, over
// three waiting changes, listed oldest first: `alpha`, `bravo` and
// `imported-notes`. A fourth skill, `runbook`, has nothing waiting: the keyboard
// stays on its "Who gets it" while a change of it is written. In the panel that
// opens, the rows of the search before take neither the keyboard nor a press
// until what is typed is answered.

/** What the picker that the "Who gets it" button opens is called. */
const PICKER_NAME = "Who gets it";

async function openNeedsApproval(page: Page): Promise<Locator> {
  await page.goto(fixture("skill-review-keyboard"));
  await page.getByRole("tab", { name: /^Needs approval/ }).click();
  const waiting = page.getByRole("table", { name: "Needs approval" });
  await expect(waiting.getByRole("checkbox")).toHaveCount(4);
  return waiting;
}

/** The button in `name`'s row that opens its review. */
function openerOf(waiting: Locator, name: string): Locator {
  return waiting.getByRole("button", { name, exact: true });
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
  await press(page, openerOf(waiting, name));
  const review = page.getByRole("dialog", { name });
  await expect(review).toBeVisible();
  return review;
}

test('is on the Needs approval tab after "Replace & approve", as Approve goes with the last tick', async ({
  page,
}) => {
  const waiting = await openNeedsApproval(page);
  // In the bar at the foot, which stands while anything is ticked.
  const approve = page.getByRole("button", { name: "Approve", exact: true });
  await waiting
    .getByRole("checkbox", { name: "Select imported-notes" })
    .click();

  await press(page, approve);
  await press(
    page,
    page.getByRole("button", { name: "Replace & approve", exact: true }),
  );

  await expect(openerOf(waiting, "imported-notes")).toHaveCount(0);
  await expect(approve).toHaveCount(0);
  await expect(
    page.getByRole("tab", { name: /^Needs approval/ }),
  ).toBeFocused();
});

test("is on the row that opened a review closed without a decision", async ({
  page,
}) => {
  const waiting = await openNeedsApproval(page);
  const review = await openReview(page, waiting, "bravo");

  await page.keyboard.press("Escape");

  await expect(review).toHaveCount(0);
  await expect(openerOf(waiting, "bravo")).toBeFocused();
});

test("is on the review itself once it steps to the next change, and on the Needs approval tab when it closes after its first row is gone", async ({
  page,
}) => {
  const waiting = await openNeedsApproval(page);
  const review = await openReview(page, waiting, "alpha");

  await press(page, review.getByRole("button", { name: "Approve" }));

  const next = page.getByRole("dialog", { name: "bravo" });
  await expect(next).toBeVisible();
  await expect(next).toBeFocused();

  await page.keyboard.press("Escape");

  await expect(next).toHaveCount(0);
  await expect(openerOf(waiting, "alpha")).toHaveCount(0);
  await expect(
    page.getByRole("tab", { name: /^Needs approval/ }),
  ).toBeFocused();
});

/** Opens `runbook` from the Shared tab; the "Who gets it" button of its dialog. */
async function openAppliesTo(page: Page): Promise<Locator> {
  await page.goto(fixture("skill-review-keyboard"));
  await page.getByRole("button", { name: "runbook", exact: true }).click();
  return page
    .getByRole("dialog", { name: "runbook" })
    .getByRole("button", { name: /^Who gets it/ });
}

for (const change of [
  {
    way: "wider",
    box: "Acme and everyone's Personal",
    asks: false,
    says: "Acme and everyone's Personal",
  },
  {
    way: "narrower, through the question",
    box: "Release bot",
    asks: true,
    says: "Only Release bot",
  },
]) {
  test(`is on "Who gets it" while it is set ${change.way}, and once that is written`, async ({
    page,
  }) => {
    const appliesTo = await openAppliesTo(page);
    await page.evaluate(() => window.dispatchEvent(new Event("hold-writes")));

    await press(page, appliesTo);
    const panel = page.getByRole("dialog", { name: PICKER_NAME });
    await panel.getByRole("checkbox", { name: change.box }).focus();
    await page.keyboard.press("Space");
    await press(page, panel.getByRole("button", { name: "Apply" }));
    if (change.asks) {
      const question = page.getByRole("dialog", { name: "Narrow runbook?" });
      await press(page, question.getByRole("button", { name: "Narrow" }));
      await expect(question).toHaveCount(0);
    }

    await expect(panel).toHaveCount(0);
    await expect(appliesTo).toBeDisabled();
    // A browser takes the focus off a button that turns natively disabled.
    await nextFrames(page, 2);
    await expect(appliesTo).toBeFocused();

    await page.evaluate(() => window.dispatchEvent(new Event("answer-writes")));

    await expect(appliesTo).toBeEnabled();
    await expect(appliesTo).toContainText(change.says);
    await expect(appliesTo).toBeFocused();
  });
}

test('is on "Who gets it" when that is written while its panel is still closing', async ({
  page,
}) => {
  const appliesTo = await openAppliesTo(page);
  // Paused, the panel's closing animation cannot end before the write is
  // answered, however slow the computer.
  const holdsPanel = await page.addStyleTag({
    content:
      '[data-slot="popover-content"][data-state="closed"] { animation-play-state: paused !important; }',
  });
  await page.evaluate(() => window.dispatchEvent(new Event("hold-writes")));

  await press(page, appliesTo);
  const panel = page.getByRole("dialog", { name: PICKER_NAME });
  await panel
    .getByRole("checkbox", { name: "Acme and everyone's Personal" })
    .focus();
  await page.keyboard.press("Space");
  const apply = panel.getByRole("button", { name: "Apply" });
  await press(page, apply);
  const spinner = appliesTo.locator("xpath=following-sibling::*");
  await expect(spinner).toHaveCount(1);
  // A browser takes the focus off a button that turns natively disabled.
  await nextFrames(page, 2);

  await page.evaluate(() => window.dispatchEvent(new Event("answer-writes")));
  await expect(appliesTo).toBeEnabled();
  // The spinner's going redraws the skill's dialog, which is when a window
  // around it takes a focus left on the page.
  await expect(spinner).toHaveCount(0);
  const closingPanel = page.locator('[data-slot="popover-content"]');
  await expect(closingPanel).toHaveAttribute("data-state", "closed");
  // Apply still holds the focus the button is to get back. The end of this case
  // cannot show that alone: Chrome can blur a disabled control inside React's
  // own commit, where the popover hears nothing and hands the focus back anyway.
  await expect(apply).toBeFocused();

  await holdsPanel.evaluate((style) => {
    style.textContent = "";
  });
  await expect(closingPanel).toHaveCount(0);
  await expect(appliesTo).toBeFocused();
});

/** The "Who gets it" panel of `runbook`, once both bots are listed. */
async function openPanel(page: Page): Promise<Locator> {
  await press(page, await openAppliesTo(page));
  const panel = page.getByRole("dialog", { name: PICKER_NAME });
  await expect(
    panel.getByRole("checkbox", { name: "Review bot" }),
  ).toBeVisible();
  return panel;
}

async function expectSearchSent(page: Page, words: string): Promise<void> {
  await expect(page.locator("body")).toHaveAttribute(
    "data-places-asked",
    words,
  );
}

/** Holds the answers, and searches the panel for `words`. */
async function searchWithoutAnswer(
  page: Page,
  panel: Locator,
  words: string,
): Promise<void> {
  await page.evaluate(() => window.dispatchEvent(new Event("hold-places")));
  await panel.getByRole("searchbox").fill(words);
  await expectSearchSent(page, words);
}

/**
 * Stops the page's clock, installed before the page loaded, so that the pause
 * after typing does not run out, and no search goes out, until it resumes.
 */
async function stopClock(page: Page): Promise<void> {
  await page.clock.pauseAt((await page.evaluate(() => Date.now())) + 10_000);
}

/** A press where `control` is drawn, whether or not it can take one. */
async function pressWhereDrawn(page: Page, control: Locator): Promise<void> {
  const at = await centreOf(control);
  await page.mouse.click(at.x, at.y);
}

test("goes from the search to Cancel while its answer is on its way, past the rows of the search before", async ({
  page,
}) => {
  const panel = await openPanel(page);
  await searchWithoutAnswer(page, panel, "rev");
  await expect(
    panel.getByRole("checkbox", { name: "Release bot" }),
  ).toBeVisible();

  await page.keyboard.press("Tab");

  await expect(panel.getByRole("button", { name: "Cancel" })).toBeFocused();
});

test("goes to Cancel at a Tab in the typing pause, and back to a row, which Space ticks, once the search is answered", async ({
  page,
}) => {
  await page.clock.install();
  const panel = await openPanel(page);
  await stopClock(page);
  await panel.getByRole("searchbox").fill("rev");

  await page.keyboard.press("Tab");

  await expect(panel.getByRole("button", { name: "Cancel" })).toBeFocused();
  await page.clock.resume();
  await expect(
    panel.getByRole("checkbox", { name: "Release bot" }),
  ).toHaveCount(0);
  await page.keyboard.press("Shift+Tab");
  const review = panel.getByRole("checkbox", { name: "Review bot" });
  await expect(review).toBeFocused();
  await page.keyboard.press("Space");
  await expect(review).toBeChecked();
});

test("ticks nothing at a press on a row of the search before, in the typing pause or while the answer is on its way", async ({
  page,
}) => {
  await page.clock.install();
  const panel = await openPanel(page);
  const release = panel.getByRole("checkbox", { name: "Release bot" });
  const review = panel.getByRole("checkbox", { name: "Review bot" });
  await page.evaluate(() => window.dispatchEvent(new Event("hold-places")));
  await stopClock(page);
  await panel.getByRole("searchbox").fill("rev");

  await pressWhereDrawn(page, release);
  await page.clock.resume();
  await expectSearchSent(page, "rev");
  await pressWhereDrawn(page, review);
  await nextFrames(page, 2);

  await expect(release).not.toBeChecked();
  await expect(review).not.toBeChecked();
  // A tick on a bot would have taken the tick off everyone.
  await expect(
    panel.getByRole("checkbox", { name: "All of Acme" }),
  ).toBeChecked();
});
