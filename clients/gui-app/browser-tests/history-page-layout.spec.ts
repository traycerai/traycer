import { expect, test, type Locator, type Page } from "@playwright/test";

import { boxOf, fixture, wheelsDelivered } from "./support/fixtures.ts";

// History's wide page (`src/__tests__/browser/history-page.tsx`): where the
// sidebar gives way to the Filters button, what fits, what scrolls, the drawer
// by keyboard and the size of its buttons. jsdom can decide none of these: it
// has no layout and evaluates no container query. `frame=<px>` is the width
// History is given, inside a window wide enough not to be a phone.

const WINDOW = { width: 1000, height: 700 };
const WIDTHS = [860, 859, 614] as const;
const SECTIONS = [
  "Labels",
  "Owner",
  "Computers",
  "Repositories",
  "Folders",
] as const;

test.use({ viewport: WINDOW, deviceScaleFactor: 1 });

const frame = (page: Page): Locator => page.getByTestId("history-frame");
const sidebar = (page: Page): Locator =>
  page.getByRole("complementary", { name: "Filters" });
const filtersButton = (page: Page): Locator =>
  page.getByRole("button", { name: /^Filters(, \d+ on)?$/ });
const drawer = (page: Page): Locator =>
  page.getByTestId("history-filter-drawer");
const list = (page: Page): Locator => page.locator("[data-history-scroll]");
/** Everything above the list: search, sort, More, the narrow row and chips. */
const toolbar = (page: Page): Locator =>
  list(page).locator("xpath=preceding-sibling::div[1]");

async function open(page: Page, width: number, query: string): Promise<void> {
  await page.goto(
    `${fixture("history-page")}?frame=${String(width)}${query === "" ? "" : `&${query}`}`,
  );
  await expect(list(page).getByRole("link").first()).toBeVisible();
  // The filters have arrived once the sidebar, shown or not, has the section.
  await expect(
    page.locator("aside").getByText("Computers", { exact: true }),
  ).toBeAttached();
}

/** Turns three filters on where this width keeps them. */
async function pickThreeFilters(page: Page, width: number): Promise<void> {
  const wide = width >= 860;
  if (!wide) await filtersButton(page).click();
  const scope = wide ? sidebar(page) : drawer(page);
  // Two computers, so Any / All is on screen with them. The second is one the
  // directory no longer lists.
  for (const name of ["Mine", "MacBook Air", "Removed computer …udio-7"])
    await scope.getByRole("button", { name, exact: true }).click();
  if (!wide) {
    await page.keyboard.press("Escape");
    await expect(drawer(page)).toHaveCount(0);
  }
  await expect(
    page.getByRole("list", { name: "Filters on" }).getByRole("listitem"),
  ).toHaveCount(3);
}

for (const width of WIDTHS) {
  test(`at ${String(width)} px the filters are ${width >= 860 ? "a sidebar" : "behind a button"}`, async ({
    page,
  }) => {
    await open(page, width, "");
    expect((await boxOf(frame(page))).width).toBe(width);

    await expect(sidebar(page)).toBeVisible({ visible: width >= 860 });
    await expect(filtersButton(page)).toBeVisible({ visible: width < 860 });
  });

  test(`at ${String(width)} px nothing reaches past the right edge`, async ({
    page,
  }) => {
    await open(page, width, "historyQuery=sandbox");
    await pickThreeFilters(page, width);
    await expect(list(page).getByRole("link").first()).toBeVisible();

    const past = await frame(page).evaluate((root) => {
      const edge = root.getBoundingClientRect().right;
      return Array.from(root.querySelectorAll<HTMLElement>("*"))
        .filter((element) => {
          const box = element.getBoundingClientRect();
          // A truncated name's inner text runs on behind its ellipsis.
          const clipped =
            element.parentElement?.closest(".truncate, .sr-only") ?? null;
          return box.width > 0 && clipped === null && box.right > edge + 0.5;
        })
        .map(
          (element) =>
            `${element.tagName} "${element.textContent.slice(0, 40)}" ends ${String(element.getBoundingClientRect().right - edge)} px past`,
        );
    });
    expect(past).toEqual([]);

    for (const [name, part] of [
      ["frame", frame(page)],
      ["toolbar", toolbar(page)],
      ["search row", toolbar(page).locator("> div").first()],
    ] as const) {
      const sideways = await part.evaluate((element) => {
        element.scrollLeft = 1_000;
        return {
          moved: element.scrollLeft,
          over: element.scrollWidth - element.clientWidth,
        };
      });
      expect(sideways, name).toEqual({ moved: 0, over: 0 });
    }
  });
}

test("the list and the sidebar scroll on their own, under a toolbar that stays", async ({
  page,
}) => {
  await page.setViewportSize({ width: WINDOW.width, height: 420 });
  await open(page, 860, "");
  const search = page.getByRole("searchbox");
  const before = await boxOf(search);
  const scrollTop = (part: Locator) =>
    part.evaluate((element) => element.scrollTop);

  const listBox = await boxOf(list(page));
  await page.mouse.move(listBox.x + listBox.width / 2, listBox.y + 100);
  await wheelsDelivered(page, [{ deltaX: 0, deltaY: 600 }], 0);
  await expect.poll(() => scrollTop(list(page))).toBeGreaterThan(0);
  expect(await boxOf(search)).toEqual(before);
  expect(await scrollTop(sidebar(page))).toBe(0);

  const listAt = await scrollTop(list(page));
  const sideBox = await boxOf(sidebar(page));
  await page.mouse.move(sideBox.x + sideBox.width / 2, sideBox.y + 100);
  await wheelsDelivered(page, [{ deltaX: 0, deltaY: 300 }], 0);
  await expect.poll(() => scrollTop(sidebar(page))).toBeGreaterThan(0);
  expect(await scrollTop(list(page))).toBe(listAt);
  expect(await boxOf(search)).toEqual(before);
});

test("at 859 px the drawer works by keyboard alone and fits the frame", async ({
  page,
}) => {
  await open(page, 859, "");
  const button = filtersButton(page);
  const focused = (locator: Locator) =>
    locator.evaluate((element) => element === document.activeElement);
  for (let press = 0; press < 20 && !(await focused(button)); press += 1)
    await page.keyboard.press("Tab");
  await expect(button).toBeFocused();

  await page.keyboard.press("Enter");
  await expect(drawer(page)).toBeVisible();
  const outer = await boxOf(frame(page));
  // Polled: the drawer slides in.
  await expect.poll(async () => (await boxOf(drawer(page))).x).toBe(outer.x);
  const inner = await boxOf(drawer(page));
  expect(inner.width).toBeLessThanOrEqual(320);
  expect(inner.y).toBeGreaterThanOrEqual(outer.y);
  expect(inner.x + inner.width).toBeLessThanOrEqual(outer.x + outer.width);
  expect(inner.y + inner.height).toBeLessThanOrEqual(outer.y + outer.height);

  const reached = new Set<string>();
  let picked = false;
  for (
    let press = 0;
    press < 80 && reached.size < SECTIONS.length;
    press += 1
  ) {
    await page.keyboard.press("Tab");
    const at = await page.evaluate(() => {
      const active = document.activeElement;
      const section = active?.closest("section[aria-labelledby]") ?? null;
      const id = section?.getAttribute("aria-labelledby") ?? null;
      return {
        section: id === null ? null : document.getElementById(id)?.textContent,
        inDrawer: Boolean(
          active?.closest('[data-testid="history-filter-drawer"]'),
        ),
      };
    });
    expect(at.inDrawer).toBe(true);
    if (typeof at.section !== "string") continue;
    reached.add(at.section);
    if (at.section === "Owner" && !picked) {
      await page.keyboard.press("Space");
      picked = true;
    }
  }
  expect([...reached]).toEqual([...SECTIONS]);
  const mine = drawer(page).getByRole("button", { name: "Mine", exact: true });
  await expect(mine).toHaveAttribute("aria-pressed", "true");

  // A folder row shows its computer in a tooltip on focus, and that tooltip
  // takes the first Escape. Back to a row without one before closing.
  for (let press = 0; press < 40 && !(await focused(mine)); press += 1)
    await page.keyboard.press("Shift+Tab");
  await expect(mine).toBeFocused();
  await expect(page.getByRole("tooltip")).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(drawer(page)).toHaveCount(0);
  await expect(button).toBeFocused();
});

/** The buttons of `scope` that are on screen and under 24 px either way. */
async function smallButtons(scope: Locator): Promise<string[]> {
  return scope.locator("button:visible").evaluateAll((buttons) =>
    buttons.flatMap((button) => {
      const { width, height } = button.getBoundingClientRect();
      if (width >= 24 && height >= 24) return [];
      const name =
        button.getAttribute("aria-label") ?? button.textContent.trim();
      return [`"${name}" is ${String(width)} x ${String(height)}`];
    }),
  );
}

test("every button is at least 24 px each way", async ({ page }) => {
  await open(page, 860, "historyQuery=sandbox");
  await pickThreeFilters(page, 860);
  expect.soft(await smallButtons(sidebar(page)), "sidebar").toEqual([]);
  expect
    .soft(await smallButtons(toolbar(page)), "toolbar and chips")
    .toEqual([]);

  await open(page, 859, "historyQuery=sandbox");
  await pickThreeFilters(page, 859);
  expect.soft(await smallButtons(toolbar(page)), "narrow toolbar").toEqual([]);
  await filtersButton(page).click();
  await expect(drawer(page)).toBeVisible();
  expect.soft(await smallButtons(drawer(page)), "drawer").toEqual([]);
});
