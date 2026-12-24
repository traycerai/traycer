import { expect, test, type Locator, type Page } from "@playwright/test";

import { boxOf, fixture } from "./support/fixtures.ts";

// A PROVIDER TAB'S SEARCH IN ITS SCROLLING PANE, IN REAL CHROME.
//
// The real `ProviderMcpTab` over forty servers, in the Providers page's section
// pane. From `md` up the search stays at the pane's top while the rows pass
// under it, filled with the colour of the surface it sits on; on a phone it
// scrolls away with them. Sticky position and paint are layout: jsdom has none.

async function openList(
  page: Page,
  surface: "page" | "dialog",
): Promise<Locator> {
  await page.goto(`${fixture("provider-mcp-remedies")}?pane=${surface}`);
  await page.waitForFunction("window.__kimiMcpProbe?.ready === true");
  await page.evaluate("window.__kimiMcpProbe.setScenario('many')");
  await expect(page.getByText("tool-39", { exact: true })).toBeAttached();
  return page.getByRole("textbox", { name: "Search servers" });
}

/** The first painted fill behind the search box, and the surface's own. */
function fills(
  field: Locator,
): Promise<{ readonly behind: string; readonly surface: string }> {
  return field.evaluate((input) => {
    // Past the box's own group, which draws a fill of its own in dark.
    let element =
      input.closest('[data-slot="input-group"]')?.parentElement ?? null;
    while (
      element !== null &&
      getComputedStyle(element).backgroundColor === "rgba(0, 0, 0, 0)"
    )
      element = element.parentElement;
    const surface = input.closest('[data-testid="surface"]');
    if (element === null || surface === null)
      throw new Error("the search has no fill behind it");
    if (element === surface)
      throw new Error("nothing fills behind the search but the surface");
    return {
      behind: getComputedStyle(element).backgroundColor,
      surface: getComputedStyle(surface).backgroundColor,
    };
  });
}

test.describe("desktop", () => {
  test.use({ viewport: { width: 1000, height: 600 } });

  test("keeps the search at the top of the pane while its rows scroll", async ({
    page,
  }) => {
    const search = await openList(page, "page");
    const pane = page.getByTestId("pane");

    await page.getByText("tool-39", { exact: true }).scrollIntoViewIfNeeded();

    await expect
      .poll(() => pane.evaluate((element) => element.scrollTop))
      .toBeGreaterThan(200);
    const frame = await boxOf(pane);
    const box = await boxOf(search);
    expect(box.y).toBeGreaterThanOrEqual(frame.y);
    expect(box.y - frame.y).toBeLessThanOrEqual(16);
    await expect(search).toBeInViewport({ ratio: 1 });
  });

  for (const surface of ["page", "dialog"] as const) {
    test(`fills behind the search with the ${surface}'s own colour, light and dark`, async ({
      page,
    }) => {
      const search = await openList(page, surface);
      const seen: string[] = [];

      for (const colorScheme of ["light", "dark"] as const) {
        await page.emulateMedia({ colorScheme });
        await expect(page.locator("html")).toContainClass(colorScheme);
        await expect
          .poll(async () => {
            const fill = await fills(search);
            return fill.behind === fill.surface;
          })
          .toBe(true);
        seen.push((await fills(search)).surface);
      }
      // The two passes really were two themes.
      expect(seen[0]).not.toBe(seen[1]);
    });
  }
});

test.describe("phone", () => {
  test.use({ viewport: { width: 390, height: 700 } });

  test("lets the search scroll away with its rows", async ({ page }) => {
    const search = await openList(page, "page");
    await expect(search).toBeInViewport();

    await page.getByText("tool-39", { exact: true }).scrollIntoViewIfNeeded();

    await expect(search).not.toBeInViewport();
  });
});
