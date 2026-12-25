import { expect, test, type Locator, type Page } from "@playwright/test";

import { boxOf, fixture, nextFrames, type Box } from "./support/fixtures.ts";

// The History "Browse all" list: windowing, the floating menu's placement, the
// drawer it covers and the focus it hands back all need real boxes and real
// input. The first fixture is the real filters over 500 computers.

const COMPUTERS_SHOWN_UNDER_ALL = 260;
const SECTIONS = ["Labels", "Computers", "Repositories", "Folders"] as const;

/** A section's button for its whole list: "Browse all …", or "Find a folder". */
function browseAll(page: Page, section: string): Locator {
  return page
    .getByRole("region", { name: section })
    .getByRole("button", { name: /^(Browse all |Find a folder)/ });
}

async function openSection(page: Page, section: string): Promise<Locator> {
  await browseAll(page, section).click();
  const menu = page.getByRole("dialog", { name: section });
  await expect(menu).toBeVisible();
  return menu;
}

/** The box once the menu's opening animation is over, or was cut short. */
async function settledBox(page: Page, locator: Locator): Promise<Box> {
  await locator.evaluate(async (element) => {
    const running = (): Animation[] =>
      element
        .getAnimations()
        .filter((animation) => animation.playState === "running");
    // An animation that is cancelled rejects, and another can take its place.
    while (running().length > 0)
      await Promise.allSettled(
        running().map((animation) => animation.finished),
      );
  });
  await nextFrames(page, 2);
  return boxOf(locator);
}

/** Whether the row the search names is mounted and wholly inside the list. */
async function highlightState(search: Locator): Promise<{
  readonly position: number;
  readonly visible: boolean;
}> {
  return search.evaluate((input) => {
    const id = input.getAttribute("aria-activedescendant");
    const row = id === null ? null : document.getElementById(id);
    const list = row?.closest('[role="listbox"]') ?? null;
    if (row === null || list === null) return { position: 0, visible: false };
    const rowBox = row.getBoundingClientRect();
    const listBox = list.getBoundingClientRect();
    return {
      position: Number(row.getAttribute("aria-posinset")),
      visible:
        rowBox.top >= listBox.top - 0.5 &&
        rowBox.bottom <= listBox.bottom + 0.5,
    };
  });
}

test("500 computers mount only the rows in view, and ArrowDown keeps the highlight in sight", async ({
  page,
}) => {
  await page.goto(fixture("history-browse-menu"));
  // The most rows in the page at once, from before the menu exists: a single
  // frame with an unbounded list mounts all of them and then drops them.
  const mounted = await page.evaluateHandle(() => {
    const seen = { peak: 0 };
    new MutationObserver(() => {
      const now = document.querySelectorAll('[role="option"]').length;
      seen.peak = Math.max(seen.peak, now);
    }).observe(document.body, { childList: true, subtree: true });
    return seen;
  });
  const menu = await openSection(page, "Computers");
  const rows = menu.getByRole("option");
  const search = menu.getByRole("combobox");
  await expect(rows.first()).toBeVisible();
  await expect(rows.first()).toHaveAttribute(
    "aria-setsize",
    String(COMPUTERS_SHOWN_UNDER_ALL),
  );
  await nextFrames(page, 2);
  const { peak } = await mounted.jsonValue();
  expect(peak).toBeGreaterThan(0);
  expect(peak).toBeLessThan(40);

  // One key held: the first press and its auto-repeats, well past the fold.
  await expect(search).toBeFocused();
  for (let press = 1; press <= 40; press += 1) {
    await page.keyboard.down("ArrowDown");
    await expect
      .poll(() => highlightState(search))
      .toEqual({ position: press, visible: true });
  }
  await page.keyboard.up("ArrowDown");
  expect(await rows.count()).toBeLessThan(40);

  // Up from the first row wraps to the far end of the list.
  await search.fill(" ");
  await search.press("ArrowUp");
  await expect
    .poll(() => highlightState(search))
    .toEqual({ position: COMPUTERS_SHOWN_UNDER_ALL, visible: true });
});

test.describe("in a small window", () => {
  test.use({ viewport: { width: 1000, height: 480 } });

  test("every menu opens beside the sidebar inside the frame and holds its box while searching", async ({
    page,
  }) => {
    await page.goto(fixture("history-browse-menu"));
    const frame = await boxOf(page.getByTestId("frame"));
    const sidebar = await boxOf(page.getByTestId("sidebar"));

    for (const section of SECTIONS) {
      await browseAll(page, section).scrollIntoViewIfNeeded();
      const menu = await openSection(page, section);
      const open = await settledBox(page, menu);
      expect(open.x, section).toBeGreaterThanOrEqual(sidebar.x + sidebar.width);
      expect(open.y, section).toBeGreaterThanOrEqual(frame.y);
      expect(open.x + open.width, section).toBeLessThanOrEqual(
        frame.x + frame.width,
      );
      expect(open.y + open.height, section).toBeLessThanOrEqual(
        frame.y + frame.height,
      );

      // A search that leaves only some rows.
      const all = await menu
        .getByRole("option")
        .first()
        .getAttribute("aria-setsize");
      await menu.getByRole("combobox").fill("37");
      await expect(menu.getByRole("status")).toContainText("match");
      await expect(menu.getByRole("option").first()).not.toHaveAttribute(
        "aria-setsize",
        String(all),
      );
      expect(await settledBox(page, menu), section).toEqual(open);
      // Then one that matches nothing.
      await menu.getByRole("combobox").fill("zzz");
      await expect(menu.getByRole("option")).toHaveCount(0);
      expect(await settledBox(page, menu), section).toEqual(open);
      await page.keyboard.press("Escape");
      await expect(menu).toBeHidden();
    }
  });
});

test("inside the History dialog the menu takes the keyboard, and Escape closes it alone", async ({
  page,
}) => {
  await page.goto(`${fixture("history-browse-menu")}?dialog`);
  const dialog = page.getByTestId("history-dialog");
  await settledBox(page, dialog);
  const trigger = browseAll(page, "Computers");
  const menu = await openSection(page, "Computers");
  const search = menu.getByRole("combobox");
  await expect(search).toBeFocused();
  await page.keyboard.type("sandbox");
  await expect(menu.getByRole("status")).toContainText("matches");

  await page.keyboard.press("Escape");
  await expect(menu).toBeHidden();
  await expect(dialog).toHaveAttribute("data-state", "open");
  await expect(trigger).toBeFocused();
});

test("picks keep the menu open, and closing it hands focus back to Browse all", async ({
  page,
}) => {
  await page.goto(fixture("history-browse-menu"));
  const trigger = browseAll(page, "Computers");
  const menu = await openSection(page, "Computers");
  const section = page.getByRole("region", { name: "Computers" });
  const match = section.getByRole("group", { name: "Match Computers" });
  await expect(match).toBeHidden();

  await menu.getByRole("option", { name: /^sandbox-review-7401 / }).click();
  await menu.getByRole("option", { name: /^sandbox-review-7398 / }).click();
  await expect(menu).toBeVisible();
  await expect(menu.getByRole("combobox")).toBeFocused();
  const picked = ["sandbox-review-7401", "sandbox-review-7398"];
  await expect(
    page.getByRole("list", { name: "Filters on" }).getByRole("listitem"),
  ).toHaveText(picked);
  // The Any / All keys are pressed buttons too; the rows are the named ones.
  await expect(
    section.getByRole("button", { name: /^sandbox-review-/, pressed: true }),
  ).toHaveText(picked);
  await expect(match).toBeVisible();

  await page.keyboard.press("Escape");
  await expect(menu).toBeHidden();
  await expect(trigger).toBeFocused();

  await openSection(page, "Computers");
  await trigger.click();
  await expect(menu).toBeHidden();
  await expect(trigger).toHaveAttribute("aria-expanded", "false");
});

test("over a drawer the list covers it, and leaving hands focus back a level at a time", async ({
  page,
}) => {
  await page.goto(`${fixture("history-browse-menu")}?cover`);
  const filters = page.getByRole("button", { name: "Filters", exact: true });
  await filters.click();
  const drawer = page.getByTestId("history-filter-drawer");
  const trigger = drawer.getByRole("button", {
    name: "Browse all computers",
    includeHidden: true,
  });
  /** Whether the button under the list still takes focus. */
  const reachable = (): Promise<boolean> =>
    trigger.evaluate((button: HTMLElement) => {
      button.focus();
      return document.activeElement === button;
    });
  await trigger.click();
  const menu = page.getByRole("dialog", { name: "Computers" });
  const drawerBox = await settledBox(page, drawer);
  const cover = await settledBox(page, menu);
  // The drawer's end border is outside the box the cover fills.
  expect(cover).toEqual({ ...drawerBox, width: drawerBox.width - 1 });
  // The list takes the height the heading, search and chips leave.
  const list = await boxOf(menu.getByRole("listbox"));
  expect(list.y + list.height).toBeCloseTo(cover.y + cover.height, 0);
  expect(await reachable()).toBe(false);

  // Tab goes round inside the list, never to what it covers.
  const back = menu.getByRole("button", { name: "Back" });
  const last = menu.getByRole("button", { name: "Removed" });
  await last.focus();
  await page.keyboard.press("Tab");
  await expect(back).toBeFocused();
  await page.keyboard.press("Shift+Tab");
  await expect(last).toBeFocused();

  // Home moves the caret in the search, and Enter on Back leaves the list.
  const search = menu.getByRole("combobox");
  await search.pressSequentially("bc");
  await page.keyboard.press("Home");
  await page.keyboard.type("a");
  await expect.soft(search).toHaveValue("abc");
  await back.press("Enter");
  await expect(menu).toBeHidden();
  await expect(trigger).toBeFocused();

  await trigger.click();
  await expect(menu.getByRole("combobox")).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(menu).toBeHidden();
  await expect(trigger).toBeFocused();
  // A closing drawer stays on screen while it animates out, so read its state.
  await expect(drawer).toHaveAttribute("data-state", "open");
  expect(await reachable()).toBe(true);

  // A press on the heading keeps the keyboard in the list.
  await trigger.click();
  await menu.getByRole("heading").click();
  await page.keyboard.press("Escape");
  await expect(menu).toBeHidden();
  await expect(drawer).toHaveAttribute("data-state", "open");

  await page.keyboard.press("Escape");
  await expect(drawer).toBeHidden();
  await expect(filters).toBeFocused();
});

test("Escape after a press under a short list goes back to the drawer", async ({
  page,
}) => {
  await page.goto(`${fixture("history-page")}?frame=700`);
  await page.getByRole("button", { name: "Filters", exact: true }).click();
  const drawer = page.getByTestId("history-filter-drawer");
  await drawer
    .getByRole("button", { name: "Browse all labels", exact: true })
    .click();
  const menu = page.getByRole("dialog", { name: "Labels" });
  const rows = menu.getByRole("option");
  await expect(rows).toHaveCount(7);
  await settledBox(page, drawer);
  const cover = await settledBox(page, menu);
  const last = await boxOf(rows.last());
  const manage = await boxOf(
    menu.getByRole("button", { name: "Manage labels" }),
  );
  const blank = {
    x: cover.x + cover.width / 2,
    y: cover.y + cover.height - 20,
  };
  expect(blank.y).toBeGreaterThan(last.y + last.height);
  expect(blank.y).toBeGreaterThan(manage.y + manage.height);

  await page.mouse.click(blank.x, blank.y);
  await page.keyboard.press("Escape");

  await expect(menu).toBeHidden();
  await expect(drawer).toHaveAttribute("data-state", "open");
});

test("narrowing History until its sidebar goes closes the menu beside it", async ({
  page,
}) => {
  await page.goto(fixture("history-page"));
  const sidebar = page.getByRole("complementary", { name: "Filters" });
  await sidebar.getByRole("button", { name: "Browse all computers" }).click();
  const menu = page.getByRole("dialog", { name: "Computers" });
  await expect(menu).toBeVisible();

  // The element that holds the page sets the width History is given.
  const setWidth = (width: string): Promise<void> =>
    page.getByTestId("history-frame").evaluate((frame, next) => {
      if (frame.parentElement === null) throw new Error("no holder");
      frame.parentElement.style.width = next;
    }, width);
  await setWidth("800px");
  await expect(sidebar).toBeHidden();
  await expect(menu).toBeHidden();

  // Closed, not merely concealed: it does not come back with the sidebar.
  await setWidth("1180px");
  await expect(sidebar).toBeVisible();
  await expect(menu).toBeHidden();
});

// History's root font is under 16px, where rem-sized rows come out fractional.
for (const { pointer, hasTouch, rowHeight } of [
  { pointer: "touch", hasTouch: true, rowHeight: 44 },
  { pointer: "a mouse", hasTouch: false, rowHeight: 34 },
]) {
  test.describe(`with ${pointer}`, () => {
    test.use({ hasTouch, viewport: { width: 1280, height: 720 } });

    test(`a list that fits has ${String(rowHeight)}px rows and nothing to scroll`, async ({
      page,
    }) => {
      await page.goto(fixture("history-page"));
      await page.addStyleTag({ content: "html { font-size: 15px }" });
      expect(
        await page.evaluate(() => matchMedia("(pointer: coarse)").matches),
      ).toBe(hasTouch);
      await page
        .getByRole("button", { name: "Browse all labels", exact: true })
        .click();
      const menu = page.getByRole("dialog", { name: "Labels" });
      const rows = menu.getByRole("option");
      await expect(rows).toHaveCount(7);
      await settledBox(page, menu);

      expect(
        await rows.evaluateAll((elements) =>
          elements.map((element) =>
            element instanceof HTMLElement ? element.offsetHeight : 0,
          ),
        ),
      ).toEqual(Array.from({ length: 7 }, () => rowHeight));
      expect(
        await menu
          .getByRole("listbox")
          .evaluate((list) => list.scrollHeight - list.clientHeight),
      ).toBe(0);
    });
  });
}
