import { expect, test } from "@playwright/test";

import { fixture } from "./support/fixtures.ts";

// Browser regression: the key that chooses an option does not go on to press
// what the choice opened.
//
// Radix's select chooses as Enter goes down, and the browser then clicks
// whatever holds the focus: here Cancel, in the question the choice opened.
// jsdom has no such default action, so only a real key press shows it.
//
// Drives `src/__tests__/browser/select-opens-question.html`.

test.use({ viewport: { width: 600, height: 500 }, actionTimeout: 10_000 });

for (const key of ["Enter", "Space"]) {
  test(`a question stays open when ${key} chose the option that asks it`, async ({
    page,
  }) => {
    await page.goto(fixture("select-opens-question"));
    await page.getByRole("combobox", { name: "Choice" }).focus();
    await page.keyboard.press("ArrowDown");
    await expect(page.getByRole("option", { name: "First" })).toBeFocused();
    await page.keyboard.press("ArrowDown");
    await expect(page.getByRole("option", { name: "Second" })).toBeFocused();

    await page.keyboard.press(key);

    const question = page.getByRole("dialog", { name: "Take the second?" });
    await expect(
      question.getByRole("button", { name: "Cancel" }),
    ).toBeFocused();
  });
}
