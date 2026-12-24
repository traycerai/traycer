import { expect, test } from "@playwright/test";

import { fixture } from "./support/fixtures.ts";

// Browser regression: the keyboard stays in a skill's open setting when the
// value it is on turns off.
//
// Radix takes the `tabindex` off an option that turns off, and the browser
// then drops the focus, so no arrow and no Enter reaches the list. jsdom leaves
// the focus where it was.
//
// Drives `src/__tests__/browser/skill-setting-turns-off.html`.

test.use({ viewport: { width: 600, height: 500 }, actionTimeout: 10_000 });

test("the first value still on takes the keyboard when the one it is on turns off", async ({
  page,
}) => {
  await page.goto(fixture("skill-setting-turns-off"));
  const value = (name: RegExp) => page.getByRole("option", { name });
  await page.getByRole("combobox", { name: "Skill setting" }).focus();
  await page.keyboard.press("ArrowDown");
  await expect(value(/^Supervised/)).toBeFocused();
  await page.keyboard.press("ArrowUp");
  await expect(value(/^Self-evolving/)).toBeFocused();

  await page.evaluate(() =>
    window.dispatchEvent(new Event("self-evolving-off")),
  );

  await expect(value(/^Self-evolving/)).toBeDisabled();
  await expect(value(/^Supervised/)).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await expect(value(/^Frozen/)).toBeFocused();
});
