import { expect, test, type Locator, type Page } from "@playwright/test";

import { centreOf, fixture } from "./support/fixtures.ts";

// Browser regression: a chat mermaid diagram's fullscreen dialog takes focus
// itself on open, and gives it back to the diagram showing a focus ring only
// when the person opened it from the keyboard.
//
// Drives `src/__tests__/browser/mermaid-dialog-focus.html`: the real
// `MermaidBlock`, its expand button and `MermaidFullscreenDialog`. Where focus
// lands, whether a tooltip opens on it and whether `:focus-visible` matches
// depend on Chrome's input modality, which jsdom does not model.
//
// What is NOT here: the diagram's drawing, copy, download and pan or zoom.

test.use({ viewport: { width: 900, height: 700 }, actionTimeout: 10_000 });

const MAX_TABS_TO_DIAGRAM = 10;

function diagram(page: Page): Locator {
  return page.getByRole("button", { name: /^Expand diagram:/ });
}

function dialog(page: Page): Locator {
  return page.getByRole("dialog");
}

function showsFocusRing(locator: Locator): Promise<boolean> {
  return locator.evaluate((element) => element.matches(":focus-visible"));
}

test("a mouse open focuses the dialog, not Copy code, and one Escape leaves the diagram without a focus ring", async ({
  page,
}) => {
  await page.goto(fixture("mermaid-dialog-focus"));
  await expect(diagram(page)).toBeVisible();

  const { x, y } = await centreOf(diagram(page));
  await page.mouse.click(x, y);

  await expect(dialog(page)).toBeFocused();
  await expect(page.getByRole("tooltip")).toHaveCount(0);

  await page.keyboard.press("Escape");

  await expect(dialog(page)).toHaveCount(0);
  await expect(diagram(page)).toBeFocused();
  expect(await showsFocusRing(diagram(page))).toBe(false);
});

test("a keyboard open returns focus to the diagram with its focus ring", async ({
  page,
}) => {
  await page.goto(fixture("mermaid-dialog-focus"));
  // A click on a plain button sets pointer modality; the first Tab then
  // switches Chrome to keyboard modality.
  await page.getByRole("button", { name: "Before the diagram" }).click();
  for (let tabs = 0; tabs < MAX_TABS_TO_DIAGRAM; tabs += 1) {
    await page.keyboard.press("Tab");
    if (await diagram(page).evaluate((el) => el === document.activeElement)) {
      break;
    }
  }
  await expect(diagram(page)).toBeFocused();
  expect(await showsFocusRing(diagram(page))).toBe(true);

  await page.keyboard.press("Enter");
  await expect(dialog(page)).toBeFocused();
  await page.keyboard.press("Escape");

  await expect(dialog(page)).toHaveCount(0);
  await expect(diagram(page)).toBeFocused();
  expect(await showsFocusRing(diagram(page))).toBe(true);
});
