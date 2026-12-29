import { expect, test, type Locator, type Page } from "@playwright/test";

import { boxOf, fixture, nextFrames } from "./support/fixtures.ts";
import { waitForFiniteAnimations } from "./support/layout-editor/waits.ts";

// The list of the skills attached to a message folds out over the message box,
// as wide as the box, and moves neither the card, the text nor, while it is
// open, itself: one height whatever a search leaves or a row opens. A pressed
// row opens below where it is. Where there is no room above, the list opens at
// the card instead, on the side of it with more room. The `skill-review-list`
// fixture mounts the real message box with twelve skills attached, and says
// what its switches do.

const CARD = /^\d+ skills? to review/;

function card(page: Page): Locator {
  return page.getByRole("button", { name: CARD });
}

function list(page: Page): Locator {
  return page.getByRole("dialog", { name: "Skills to review" });
}

function box(page: Page): Locator {
  return page.locator("[data-composer-shell]");
}

function text(page: Page): Locator {
  return box(page).locator('[contenteditable="true"]');
}

function rowNamed(page: Page, name: string): Locator {
  return list(page)
    .getByRole("listitem")
    .filter({ has: page.getByRole("checkbox", { name }) });
}

/** What opens a row's change: the whole of the row but its tick. */
function opener(row: Locator): Locator {
  return row.getByRole("button", { expanded: false });
}

/** Loads the fixture and waits until it stands still: the preview's dialog zooms in as it opens. */
async function load(page: Page, query: string): Promise<void> {
  await page.goto(`${fixture("skill-review-list")}?${query}`);
  await expect(card(page)).toBeVisible();
  await waitForFiniteAnimations(page);
}

/** Opens the list and waits until it has finished unfolding. */
async function unfold(page: Page): Promise<void> {
  await card(page).click();
  await expect(list(page)).toBeVisible();
  await list(page).evaluate((element) =>
    Promise.all(
      element.getAnimations({ subtree: true }).map((each) => each.finished),
    ),
  );
  await nextFrames(page, 2);
}

/** Who asked has come in, which the store's list says. */
async function read(page: Page): Promise<void> {
  await expect(list(page).getByText("Maya Chen").first()).toBeAttached();
  await nextFrames(page, 2);
}

test("folds out over the message box, as wide as the box, and moves neither the card nor the text", async ({
  page,
}) => {
  await load(page, "");
  const before = {
    card: await boxOf(card(page)),
    text: await boxOf(text(page)),
    box: await boxOf(box(page)),
  };

  await unfold(page);

  const open = await boxOf(list(page));
  expect(Math.abs(open.x - before.box.x)).toBeLessThanOrEqual(1);
  expect(Math.abs(open.width - before.box.width)).toBeLessThanOrEqual(1);
  // Over the box's top edge, and no further down than to it.
  expect(open.y).toBeLessThan(before.box.y);
  expect(open.y + open.height).toBeLessThanOrEqual(before.card.y + 1);
  expect(await boxOf(card(page))).toEqual(before.card);
  expect(await boxOf(text(page))).toEqual(before.text);
});

test("keeps one height while a search finds less and a row opens, with the search field and the message box where they were", async ({
  page,
}) => {
  await load(page, "");
  await unfold(page);
  await read(page);
  const search = list(page).getByRole("searchbox");
  const places = async () => ({
    list: await boxOf(list(page)),
    search: await boxOf(search),
    box: await boxOf(box(page)),
  });
  const opened = await places();

  await search.fill("triage");
  await expect(list(page).getByRole("listitem")).toHaveCount(1);
  await nextFrames(page, 2);
  expect(await places()).toEqual(opened);
  await search.fill("nothing has this");
  await expect(list(page).getByText("Nothing matches.")).toBeVisible();
  expect(await places()).toEqual(opened);

  await search.fill("");
  await opener(rowNamed(page, "release-notes")).click();
  await expect(rowNamed(page, "release-notes")).toContainText("Added by");
  await nextFrames(page, 2);
  expect(await places()).toEqual(opened);
});

test("leaves a pressed row where it is and opens below it, and brings up only one so low that its change would open out of sight", async ({
  page,
}) => {
  await load(page, "");
  await unfold(page);
  await read(page);
  const rows = list(page).getByRole("list").first();
  const opened = async (row: Locator) => {
    await expect(row).toContainText("Added by");
    await nextFrames(page, 4);
  };

  const high = rowNamed(page, "release-notes");
  const stood = (await boxOf(high)).y;
  await opener(high).click();
  await opened(high);
  expect(Math.abs((await boxOf(high)).y - stood)).toBeLessThanOrEqual(1);
  await high.getByRole("button", { expanded: true }).click();

  // The lowest row that is wholly in view.
  const bottom = await boxOf(rows);
  const names = await list(page)
    .getByRole("checkbox")
    .evaluateAll((boxes) => boxes.map((each) => each.ariaLabel ?? ""));
  let lowest = names[0];
  for (const name of names) {
    const row = await boxOf(rowNamed(page, name));
    if (row.y + row.height <= bottom.y + bottom.height + 1) lowest = name;
  }
  const low = rowNamed(page, lowest);
  const was = (await boxOf(low)).y;

  await opener(low).click();
  await opened(low);

  await expect.poll(async () => (await boxOf(low)).y).toBeLessThan(was - 40);
  const shown = (await boxOf(low)).y;
  expect(shown).toBeGreaterThanOrEqual(bottom.y - 1);
  // Its change is in the list's room, not below it.
  const line = await boxOf(low.getByText("Added by").first());
  expect(line.y).toBeLessThan(bottom.y + bottom.height);
});

test("opens under the card, over the text, as wide as the box, where the box is open to full height", async ({
  page,
}) => {
  await load(page, "expanded");
  const under = await boxOf(card(page));
  const shell = await boxOf(box(page));

  await unfold(page);

  const open = await boxOf(list(page));
  expect(open.y).toBeGreaterThanOrEqual(under.y + under.height);
  expect(Math.abs(open.x - shell.x)).toBeLessThanOrEqual(1);
  expect(Math.abs(open.width - shell.width)).toBeLessThanOrEqual(1);
  expect(open.y + open.height).toBeLessThanOrEqual(800 + 1);
});

test("opens at the card, on the side of it with more room, where a very low window leaves little over the box", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 360 });
  await load(page, "");
  const under = await boxOf(card(page));
  const shell = await boxOf(box(page));
  // With the box at the foot of the window, that is over the card.
  expect(under.y).toBeGreaterThan(360 - under.y - under.height);

  await unfold(page);

  const open = await boxOf(list(page));
  expect(open.y + open.height).toBeLessThanOrEqual(under.y + 1);
  expect(open.y).toBeGreaterThanOrEqual(-1);
  expect(Math.abs(open.width - shell.width)).toBeLessThanOrEqual(1);
});

test("folds in at a press in the text, which keeps the keyboard there, and otherwise gives it back to the card", async ({
  page,
}) => {
  await load(page, "");

  await unfold(page);
  await text(page).click();
  await expect(list(page)).toHaveCount(0);
  await expect(text(page)).toBeFocused();

  // On nothing: a line of the chat above, clear of the list.
  await unfold(page);
  await page.getByText("Line 1 of the chat above.").click();
  await expect(list(page)).toHaveCount(0);
  await expect(card(page)).toBeFocused();

  await unfold(page);
  await page.keyboard.press("Escape");
  await expect(list(page)).toHaveCount(0);
  await expect(card(page)).toBeFocused();

  await unfold(page);
  await card(page).click();
  await expect(list(page)).toHaveCount(0);
  await expect(card(page)).toBeFocused();

  // By the keyboard alone.
  await page.keyboard.press("Enter");
  await expect(list(page)).toBeVisible();
  await expect(list(page).getByRole("searchbox")).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(list(page)).toHaveCount(0);
  await expect(card(page)).toBeFocused();
});

for (const width of [1280, 400]) {
  test(`brings in who asked and how old without moving a row, at ${String(width)} px`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 800 });
    await load(page, "hold");
    await unfold(page);
    const rows = list(page).getByRole("listitem");
    await expect(rows).toHaveCount(12);
    const places = () =>
      rows.evaluateAll((each) =>
        each.map((row) => {
          const at = row.getBoundingClientRect();
          return [at.x, at.y, at.width, at.height];
        }),
      );
    const before = await places();
    // Names and what waits are there at once.
    await expect(rowNamed(page, "release-notes")).toContainText("Change");
    await expect(rowNamed(page, "store-screenshots")).toContainText(
      "2 changes",
    );
    await expect(list(page).getByText("Maya Chen")).toHaveCount(0);

    await page.evaluate(() => window.dispatchEvent(new Event("answer-list")));
    await read(page);

    expect(await places()).toEqual(before);
    // Nothing runs out of the list's sides.
    const scroll = await list(page).evaluate((element) => ({
      client: element.clientWidth,
      scroll: element.scrollWidth,
    }));
    expect(scroll.scroll).toBeLessThanOrEqual(scroll.client);
  });
}

test("keeps the Drafts pill out of sight while the list stands on the box's edge", async ({
  page,
}) => {
  await load(page, "rail");
  const drafts = page.getByRole("button", { name: "Drafts 3" });
  await expect(drafts).toBeVisible();

  await unfold(page);
  await expect(drafts).toBeHidden();

  await page.keyboard.press("Escape");
  await expect(drafts).toBeVisible();
});

test("is as wide as the draft's frame in the Drafts dialog's preview, which has no message box", async ({
  page,
}) => {
  await load(page, "preview");
  const frame = card(page).locator("xpath=../..");
  const held = await boxOf(frame);

  await unfold(page);

  const open = await boxOf(list(page));
  expect(Math.abs(open.x - held.x)).toBeLessThanOrEqual(1);
  expect(Math.abs(open.width - held.width)).toBeLessThanOrEqual(1);
});
