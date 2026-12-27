import { expect, test, type Locator, type Page } from "@playwright/test";

import { centreOf, fixture, nextFrames } from "./support/fixtures.ts";

// A window that closes over Needs approval leaves the keyboard somewhere on the
// page, never on the Settings window as a whole. The real `SkillsPage` is
// mounted inside a modal window by the `skill-review-keyboard` fixture, over
// three waiting changes, listed newest first: `alpha`, `bravo` and
// `imported-notes`. A fourth skill, `runbook`, has nothing waiting: the keyboard
// stays on its "Who gets it" while a change of it is written. In the panel that
// opens, the keyboard reaches the choices and the search, the rows of the
// search before take neither the keyboard nor a press until what is typed is
// answered. In a low window Apply stays in view, and so does the row the keyboard
// is on.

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
  const approve = page
    .getByRole("group", { name: "Selected" })
    .getByRole("button", { name: "Approve", exact: true });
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

test("stays in the table after Approve of the only one that a search leaves, with nothing left to tick", async ({
  page,
}) => {
  const waiting = await openNeedsApproval(page);
  await page.getByRole("searchbox", { name: "Search changes" }).fill("alpha");
  await waiting.getByRole("checkbox", { name: "Select alpha" }).click();

  await press(
    page,
    page
      .getByRole("group", { name: "Selected" })
      .getByRole("button", { name: "Approve", exact: true }),
  );

  await expect(waiting.getByText("Nothing matches.")).toBeVisible();
  await expect(
    waiting.getByRole("button", { name: "Skill", exact: true }),
  ).toBeFocused();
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

/**
 * The panel's choice of who gets the skill that stands for `value`, taken by it,
 * so that a case holds when the choices are worded anew.
 */
function choiceOf(
  panel: Locator,
  value: "environment" | "all_users" | "only",
): Locator {
  return panel.locator(`[role="radio"][value="${value}"]`);
}

/** Picks in the panel by the keyboard: focus, then Space. */
async function tick(page: Page, control: Locator): Promise<void> {
  await control.focus();
  await page.keyboard.press("Space");
  await expect(control).toBeChecked();
}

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
    ticks: (panel: Locator) => [choiceOf(panel, "all_users")],
    says: "Acme and everyone's Personal",
  },
  {
    way: "narrower",
    ticks: (panel: Locator) => [
      choiceOf(panel, "only"),
      panel.getByRole("checkbox", { name: "Release bot" }),
    ],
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
    for (const control of change.ticks(panel)) await tick(page, control);
    await press(page, panel.getByRole("button", { name: "Apply" }));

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
  await tick(page, choiceOf(panel, "all_users"));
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

/** The "Who gets it" panel of `runbook` on its list, once both bots are listed. */
async function openPanel(page: Page): Promise<Locator> {
  await press(page, await openAppliesTo(page));
  const panel = page.getByRole("dialog", { name: PICKER_NAME });
  await tick(page, choiceOf(panel, "only"));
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

test("is on the skill's row once its window closes, though a save put the row far above", async ({
  page,
}) => {
  await page.goto(`${fixture("skill-review-keyboard")}?many`);
  const pane = page.locator("[data-settings-panel-pane]");
  await expect(
    page.getByRole("button", { name: "alpha", exact: true }),
  ).toBeVisible();
  await pane.evaluate((element) => {
    element.scrollTop = 5000;
  });
  await nextFrames(page, 10);
  const name = await pane.evaluate((element) => {
    const onScreen = [...element.querySelectorAll("[data-row-key]")].filter(
      (row) => {
        const { top, bottom } = row.getBoundingClientRect();
        return top >= 0 && bottom <= window.innerHeight;
      },
    );
    return onScreen[Math.floor(onScreen.length / 2)]?.textContent ?? "";
  });
  expect(name).toMatch(/^filler-\d+$/);
  const opener = page.getByRole("button", { name, exact: true });
  await press(page, opener);
  const dialog = page.getByRole("dialog", { name });
  const mode = dialog.getByRole("combobox", { name: "Mode" });

  await mode.click();
  await page.getByRole("option", { name: /^Frozen/ }).click();
  await expect(mode).toContainText("Frozen");
  // The list is read again, with the row first.
  await nextFrames(page, 20);
  await page.keyboard.press("Escape");

  await expect(dialog).toHaveCount(0);
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          `${document.activeElement?.getAttribute("role") ?? ""} ${document.activeElement?.textContent ?? ""}`,
      ),
    )
    .toContain(name);
  await expect(opener).toBeFocused();
});

test('goes round to Apply, or to Cancel while Apply is off, on Shift+Tab from the choices of "Who gets it", which stays open', async ({
  page,
}) => {
  await press(page, await openAppliesTo(page));
  const panel = page.getByRole("dialog", { name: PICKER_NAME });
  const apply = panel.getByRole("button", { name: "Apply" });
  await choiceOf(panel, "environment").focus();

  await page.keyboard.press("Shift+Tab");

  await expect(apply).toBeFocused();
  // Only some, with nothing ticked yet, leaves nothing to apply.
  await tick(page, choiceOf(panel, "only"));
  await expect(apply).toBeDisabled();
  await choiceOf(panel, "only").focus();

  await page.keyboard.press("Shift+Tab");

  await expect(panel.getByRole("button", { name: "Cancel" })).toBeFocused();
  const bot = panel.getByRole("checkbox", { name: "Release bot" });
  await tick(page, bot);
  await choiceOf(panel, "only").focus();

  await page.keyboard.press("Shift+Tab");

  await expect(apply).toBeFocused();
  await expect(bot).toBeChecked();
});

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
});

/**
 * Holds the arrow down until the choice it moves to is picked: the radio group
 * picks it only while the key is down.
 */
async function arrowDownTo(page: Page, choice: Locator): Promise<void> {
  await page.keyboard.down("ArrowDown");
  await expect(choice).toBeChecked();
  await expect(choice).toBeFocused();
  await page.keyboard.up("ArrowDown");
}

test("goes through the panel by keyboard: arrows between the choices, Tab to the search, Escape back to its button", async ({
  page,
}) => {
  const appliesTo = await openAppliesTo(page);
  await press(page, appliesTo);
  const panel = page.getByRole("dialog", { name: PICKER_NAME });
  await expect(choiceOf(panel, "environment")).toBeFocused();

  await arrowDownTo(page, choiceOf(panel, "all_users"));
  await arrowDownTo(page, choiceOf(panel, "only"));
  await page.keyboard.press("Tab");
  await expect(panel.getByRole("searchbox")).toBeFocused();

  await page.keyboard.press("Escape");

  await expect(panel).toHaveCount(0);
  await expect(page.getByRole("dialog", { name: "runbook" })).toBeVisible();
  await expect(appliesTo).toBeFocused();
});

/** How far what scrolls around the search has scrolled, and could. */
function scrollAroundSearch(
  panel: Locator,
): Promise<{ readonly top: number; readonly past: number }> {
  return panel.getByRole("searchbox").evaluate((search) => {
    let node = search.parentElement;
    while (node !== null && getComputedStyle(node).overflowY !== "auto")
      node = node.parentElement;
    if (node === null) throw new Error("nothing scrolls around the search");
    return { top: node.scrollTop, past: node.scrollHeight - node.clientHeight };
  });
}

/** Whether `control` is drawn on top at its middle, so that it can be seen. */
function isSeen(control: Locator): Promise<boolean> {
  return control.evaluate((node) => {
    const box = node.getBoundingClientRect();
    return node.contains(
      document.elementFromPoint(
        box.left + box.width / 2,
        box.top + box.height / 2,
      ),
    );
  });
}

/** The panel on its list, in a window too low for all of it. */
async function openPanelInLowWindow(page: Page): Promise<Locator> {
  await page.setViewportSize({ width: 740, height: 400 });
  return openPanel(page);
}

test("shows Apply in a low window before any scrolling, over a list still three rows tall", async ({
  page,
}) => {
  const panel = await openPanelInLowWindow(page);
  const row = await panel.getByRole("listitem").first().boundingBox();
  // What scrolls holds the lists, one to a task.
  const list = await panel
    .getByRole("list")
    .first()
    .locator("..")
    .boundingBox();
  if (row === null || list === null) throw new Error("the list is not drawn");
  // Both heights are fractions of a pixel, so equal ones can differ by rounding.
  expect(list.height).toBeGreaterThan(3 * row.height - 0.5);

  // The panel does not fit, and nothing has scrolled it.
  const scroll = await scrollAroundSearch(panel);
  expect(scroll.past).toBeGreaterThan(0);
  expect(scroll.top).toBe(0);
  await expect(panel.getByRole("button", { name: "Apply" })).toBeInViewport({
    ratio: 1,
  });
});

test("keeps the row the keyboard is on in view in a low window, and brings the last one up at the wheel", async ({
  page,
}) => {
  const panel = await openPanelInLowWindow(page);
  const release = panel.getByRole("checkbox", { name: "Release bot" });
  const review = panel.getByRole("checkbox", { name: "Review bot" });
  await panel.getByRole("searchbox").focus();
  for (const [key, row] of [
    ["Tab", release],
    ["Tab", review],
    ["Shift+Tab", release],
  ] as const) {
    await page.keyboard.press(key);
    await expect(row).toBeFocused();
    await expect.poll(() => isSeen(row)).toBe(true);
  }

  // From the top again, with the last row out of sight, the wheel turns over
  // the list: past the list's own end it goes on to what is around it.
  const list = panel.getByRole("list").first().locator("..");
  await list.evaluate((node) => {
    node.scrollTop = 0;
    if (node.parentElement !== null) node.parentElement.scrollTop = 0;
  });
  await expect.poll(() => isSeen(review)).toBe(false);
  await release.hover();
  await expect
    .poll(async () => {
      await page.mouse.wheel(0, 100);
      return isSeen(review);
    })
    .toBe(true);
});
