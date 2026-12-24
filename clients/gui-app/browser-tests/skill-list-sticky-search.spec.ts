import { expect, test, type Locator, type Page } from "@playwright/test";

import { boxOf, fixture, nextFrames } from "./support/fixtures.ts";

// THE SKILLS LIST'S SEARCH AND GROUP HEADINGS IN THEIR SCROLLING PANE, IN REAL
// CHROME.
//
// The real `SkillListTab` over sixty skills in three sources, in the Settings
// pane. From `md` up, in a window at least 30rem tall, the search row stays at
// the pane's top and each group's heading sticks right under it, passing under
// it when the next one pushes it up. On a phone and in a short window the
// search scrolls away and the headings stick at the pane's top. Sticky
// position, paint order and focus scrolling are layout: jsdom has none.

interface List {
  readonly pane: Locator;
  readonly search: Locator;
  readonly bar: Locator;
  /** The second source's rows and its heading. */
  readonly group: Locator;
  readonly heading: Locator;
}

async function openList(page: Page, surface: "page" | "dialog"): Promise<List> {
  await page.goto(`${fixture("skill-table-narrow")}?pane=${surface}`);
  const table = page.getByRole("table", { name: "Skills" });
  await expect(table.getByRole("rowgroup")).toHaveCount(3);
  const group = table.getByRole("rowgroup").nth(1);
  return {
    pane: page.getByTestId("pane"),
    search: page.getByRole("searchbox", { name: "Search skills" }),
    bar: page.locator("[data-settings-sticky-toolbar]"),
    group,
    heading: group.getByRole("row").first(),
  };
}

/**
 * Scrolls the pane until the point `fraction` of the way down the second
 * group is `top` px under the pane's top. Twice, because
 * rows drawn on the way can change the heights above.
 */
async function scrollGroup(
  page: Page,
  list: List,
  to: {
    readonly fraction: number;
    readonly top: number;
  },
): Promise<void> {
  for (let pass = 0; pass < 2; pass += 1) {
    await list.group.evaluate((group, { fraction, top }) => {
      const pane = group.closest("[data-settings-panel-pane]");
      if (pane === null) throw new Error("the group is in no pane");
      const box = group.getBoundingClientRect();
      pane.scrollTop +=
        box.top +
        box.height * fraction -
        pane.getBoundingClientRect().top -
        top;
    }, to);
    await nextFrames(page, 2);
  }
}

/**
 * What is hit at ten points across `across`, at each of `ys`: the points where
 * it is none of `owners`.
 */
async function strays(
  page: Page,
  owners: readonly Locator[],
  across: Locator,
  ys: readonly number[],
): Promise<readonly string[]> {
  const { x, width } = await boxOf(across);
  const handles = await Promise.all(
    owners.map((owner) => owner.elementHandle()),
  );
  return page.evaluate(
    ({ elements, xs, heights }) =>
      heights.flatMap((y) =>
        xs.flatMap((at) => {
          const hit = document.elementFromPoint(at, y);
          return elements.some((element) => element.contains(hit))
            ? []
            : [
                `${String(at)},${String(y)}: ${hit?.outerHTML.slice(0, 80) ?? ""}`,
              ];
        }),
      ),
    {
      elements: handles,
      xs: Array.from(
        { length: 10 },
        (_unused, index) => x + 1 + ((width - 2) * index) / 9,
      ),
      heights: [...ys],
    },
  );
}

/** Points down the whole height of the bar. */
async function barHeights(bar: Locator): Promise<readonly number[]> {
  const { y, height } = await boxOf(bar);
  return [1, height / 4, height / 2, (height * 3) / 4, height - 1].map(
    (down) => y + down,
  );
}

function fillOf(locator: Locator): Promise<string> {
  return locator.evaluate(
    (element) => getComputedStyle(element).backgroundColor,
  );
}

test.describe("desktop", () => {
  test.use({ viewport: { width: 1000, height: 600 } });

  test("keeps the search at the pane's top with the current heading right under it", async ({
    page,
  }) => {
    const list = await openList(page, "page");

    await scrollGroup(page, list, { fraction: 0.5, top: 52 });

    const frame = await boxOf(list.pane);
    const search = await boxOf(list.search);
    const bar = await boxOf(list.bar);
    const heading = await boxOf(list.heading);
    expect(search.y).toBeGreaterThanOrEqual(frame.y);
    expect(search.y - frame.y).toBeLessThanOrEqual(16);
    await expect(list.search).toBeInViewport({ ratio: 1 });
    expect(Math.abs(heading.y - (bar.y + bar.height))).toBeLessThanOrEqual(1);
    expect(
      await strays(page, [list.bar], list.bar, [bar.y + bar.height / 2]),
    ).toEqual([]);
  });

  test("passes a heading under the bar as the next one pushes it up", async ({
    page,
  }) => {
    const list = await openList(page, "page");
    const bar = await boxOf(list.bar);
    const { height } = await boxOf(list.heading);
    const under = bar.height + height;

    // From the first pixel of the push until the old heading has left the pane.
    for (const pushed of [1, height / 2, height - 1, height + 8, under - 1]) {
      await scrollGroup(page, list, {
        fraction: 1,
        top: under - pushed,
      });
      const stuck = await boxOf(list.bar);
      const heading = await boxOf(list.heading);
      expect(heading.y).toBeLessThan(stuck.y + stuck.height - 0.5);
      expect(
        await strays(page, [list.bar], list.bar, await barHeights(list.bar)),
      ).toEqual([]);
    }
  });

  for (const surface of ["page", "dialog"] as const) {
    test(`leaves no seam between bar and heading on the ${surface}, both in its colour, light and dark`, async ({
      page,
    }) => {
      const list = await openList(page, surface);
      await scrollGroup(page, list, { fraction: 0.5, top: 52 });
      const seen: string[] = [];

      for (const colorScheme of ["light", "dark"] as const) {
        await page.emulateMedia({ colorScheme });
        await expect(page.locator("html")).toContainClass(colorScheme);
        const fill = await fillOf(page.getByTestId("surface"));
        await expect.poll(() => fillOf(list.bar)).toBe(fill);
        await expect.poll(() => fillOf(list.heading)).toBe(fill);
        seen.push(fill);
        const bar = await boxOf(list.bar);
        const line = bar.y + bar.height;
        expect(
          await strays(page, [list.bar, list.heading], list.heading, [
            line - 0.5,
            line,
            line + 0.5,
          ]),
        ).toEqual([]);
      }
      // The two passes really were two themes.
      expect(seen[0]).not.toBe(seen[1]);
    });
  }

  test("stops a row focused with Shift+Tab from below under the heading and bar", async ({
    page,
  }) => {
    const list = await openList(page, "page");
    const last = page.getByRole("button", { name: /^gamma-skill-/ }).last();
    await list.pane.evaluate((element) => {
      element.scrollTop = element.scrollHeight;
    });
    await nextFrames(page, 2);
    await last.focus();
    const hidden: string[] = [];

    // Far enough back to cross into the group above.
    for (let press = 0; press < 40; press += 1) {
      await page.keyboard.press("Shift+Tab");
      await nextFrames(page, 2);
      const focused = page.locator(":focus");
      const bar = await boxOf(list.bar);
      const box = await boxOf(focused);
      const covered = await strays(page, [focused], focused, [
        box.y + 1,
        box.y + box.height / 2,
      ]);
      if (box.y < bar.y + bar.height - 0.5 || covered.length > 0)
        hidden.push(`press ${String(press)} at ${String(box.y)}`);
    }

    expect(hidden).toEqual([]);
  });
});

for (const { name, viewport } of [
  { name: "short desktop window", viewport: { width: 1000, height: 440 } },
  { name: "phone", viewport: { width: 390, height: 800 } },
]) {
  test.describe(name, () => {
    test.use({ viewport });

    test("lets the search scroll away and sticks the heading at the pane's top", async ({
      page,
    }) => {
      const list = await openList(page, "page");
      await expect(list.search).toBeInViewport();

      await scrollGroup(page, list, { fraction: 0.5, top: 0 });

      await expect(list.search).not.toBeInViewport();
      const frame = await boxOf(list.pane);
      const heading = await boxOf(list.heading);
      expect(Math.abs(heading.y - frame.y)).toBeLessThanOrEqual(1);
    });
  });
}
