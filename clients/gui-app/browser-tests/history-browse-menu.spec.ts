import { expect, test, type Locator, type Page } from "@playwright/test";

import { boxOf, fixture, nextFrames, type Box } from "./support/fixtures.ts";

// The History "Browse all" list: windowing, the floating menu's placement and
// the focus it hands back all need real boxes and real input. The fixture is
// the real menu beside a stand-in sidebar, with 500 computers.

const COMPUTERS_SHOWN_UNDER_ALL = 260;
const SECTIONS = ["Labels", "Computers", "Repositories", "Folders"] as const;

function browseAll(page: Page, section: string): Locator {
  return page
    .getByRole("region", { name: section })
    .getByRole("button", { name: "Browse all" });
}

async function openSection(page: Page, section: string): Promise<Locator> {
  await browseAll(page, section).click();
  const menu = page.getByRole("dialog", { name: section });
  await expect(menu).toBeVisible();
  return menu;
}

/** The box once two successive frames agree on it: an opening menu animates. */
async function settledBox(page: Page, locator: Locator): Promise<Box> {
  await locator.evaluate(async (element) => {
    await Promise.all(
      element.getAnimations().map((animation) => animation.finished),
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

test("picks keep the menu open, and closing it hands focus back to Browse all", async ({
  page,
}) => {
  await page.goto(fixture("history-browse-menu"));
  const trigger = browseAll(page, "Repositories");
  const menu = await openSection(page, "Repositories");

  await menu.getByRole("option", { name: /^repository-10 / }).click();
  await menu.getByRole("option", { name: /^repository-11 / }).click();
  await expect(menu).toBeVisible();
  await expect(menu.getByRole("combobox")).toBeFocused();
  await expect(
    page
      .getByRole("region", { name: "Repositories" })
      .getByRole("button", { pressed: true }),
  ).toHaveText(["repository-10", "repository-11"]);

  await page.keyboard.press("Escape");
  await expect(menu).toBeHidden();
  await expect(trigger).toBeFocused();

  await openSection(page, "Repositories");
  await trigger.click();
  await expect(menu).toBeHidden();
  await expect(trigger).toHaveAttribute("aria-expanded", "false");
});

test("over a drawer the list fills it, and Back returns focus to Browse all", async ({
  page,
}) => {
  await page.goto(`${fixture("history-browse-menu")}?cover`);
  const menu = await openSection(page, "Computers");
  const drawer = await boxOf(page.getByTestId("sidebar"));
  const cover = await settledBox(page, menu);
  // The drawer's end border is outside the box the cover fills.
  expect(cover).toEqual({ ...drawer, width: drawer.width - 1 });

  // The list takes the height the heading, search and chips leave.
  const list = await boxOf(menu.getByRole("listbox"));
  expect(list.y + list.height).toBeCloseTo(cover.y + cover.height, 0);

  await menu.getByRole("button", { name: "Back" }).click();
  await expect(menu).toBeHidden();
  await expect(browseAll(page, "Computers")).toBeFocused();
});
