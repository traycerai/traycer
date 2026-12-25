import { expect, test, type Locator } from "@playwright/test";

import { fixture } from "./support/fixtures.ts";

// Every provider list of plugins, skills and connectors, with text far wider
// than a row in each place a person or a tool picks the words
// (`provider-rows-overflow.html`). A row must shorten or wrap it: a label that
// can do neither carries the row's switch and buttons out of the card and
// makes the whole Settings tab scroll sideways. jsdom has no layout to see it.

/** Each list, and how many rows it shows. */
const LISTS = {
  "host-plugins": 3,
  "host-skills": 5,
  "host-connectors": 3,
  "provider-plugins": 3,
  "provider-skills": 2,
  "provider-connectors": 2,
} as const;

/**
 * What a row, or a group in it, lets out at its sides: the part of each
 * descendant that no clipping ancestor hides. Out of the row it leaves the
 * card; out of a group it lies over the group beside it.
 */
function spills(list: Locator): Promise<string[]> {
  return list.evaluate((box) => {
    const found: string[] = [];
    for (const holder of box.querySelectorAll("li, li div, li button")) {
      const edge = holder.getBoundingClientRect();
      for (const node of holder.querySelectorAll("*")) {
        const rect = node.getBoundingClientRect();
        let { left, right } = rect;
        for (
          let clip = node.parentElement;
          clip !== null && clip !== holder;
          clip = clip.parentElement
        ) {
          if (getComputedStyle(clip).overflowX === "visible") continue;
          const clipRect = clip.getBoundingClientRect();
          left = Math.max(left, clipRect.left);
          right = Math.min(right, clipRect.right);
        }
        if (right <= left) continue;
        if (left < edge.left - 1 || right > edge.right + 1) {
          const text = node.textContent.slice(0, 40);
          found.push(`${holder.tagName} lets out ${node.tagName} "${text}"`);
        }
      }
    }
    return found;
  });
}

for (const width of [900, 390]) {
  for (const [name, rows] of Object.entries(LISTS)) {
    test(`${name} keeps long text inside its rows at ${String(width)}px`, async ({
      page,
    }) => {
      await page.setViewportSize({ width, height: 700 });
      await page.goto(fixture("provider-rows-overflow"));
      const list = page.getByTestId(name);
      await expect(list.getByRole("listitem")).toHaveCount(rows);

      expect(await spills(list)).toEqual([]);
      expect(
        await list.evaluate((node) => node.scrollWidth - node.clientWidth),
      ).toBe(0);
    });
  }
}

test("a shortened plugin source shows in full on hover", async ({ page }) => {
  await page.setViewportSize({ width: 900, height: 700 });
  await page.goto(fixture("provider-rows-overflow"));
  const row = page
    .getByTestId("host-plugins")
    .getByRole("listitem")
    .filter({ has: page.getByText("long-source", { exact: true }) });
  await row.getByText(/^\/synthetic\/home/).hover();
  await expect(page.getByRole("tooltip")).toContainText("/nested-folder/1.9.0");
});
