import { expect, test } from "@playwright/test";

import { fixture } from "./support/fixtures.ts";

// Browser regression: when the value the keyboard is on turns off in a skill's
// open setting, or "Review" beside an off value goes, the keyboard goes to the
// value that is set.
//
// Radix takes the `tabindex` off an option that turns off, and the browser
// then drops the focus, so no arrow and no Enter reaches the list. jsdom leaves
// the focus where it was. An Enter meant for the value that went must choose
// no other: on an imported skill the first one still on is Auto-update.
//
// Drives `src/__tests__/browser/skill-setting-turns-off.html`.

test.use({ viewport: { width: 600, height: 500 }, actionTimeout: 10_000 });

test("the value that is set takes the keyboard when the one it is on turns off", async ({
  page,
}) => {
  await page.goto(fixture("skill-setting-turns-off"));
  const setting = page.getByRole("combobox", { name: "Skill setting" });
  const value = (name: RegExp) => page.getByRole("option", { name });
  await setting.focus();
  await page.keyboard.press("ArrowDown");
  await expect(value(/^Supervised/)).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await expect(value(/^Self-evolving/)).toBeFocused();

  await page.evaluate(() =>
    window.dispatchEvent(new Event("self-evolving-off")),
  );

  await expect(value(/^Self-evolving/)).toBeDisabled();
  await expect(value(/^Supervised/)).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await expect(value(/^Frozen/)).toBeFocused();
  await page.keyboard.press("ArrowUp");
  await expect(value(/^Supervised/)).toBeFocused();

  await page.keyboard.press("Enter");

  await expect(page.getByRole("listbox")).toHaveCount(0);
  await expect(setting).toHaveText("Supervised");
});

test("the arrows reach Review beside the value that is off, and Enter opens it without choosing", async ({
  page,
}) => {
  await page.goto(fixture("skill-setting-turns-off"));
  const setting = page.getByRole("combobox", { name: "Skill setting" });
  const value = (name: RegExp) => page.getByRole("option", { name });
  await setting.focus();
  await page.keyboard.press("ArrowDown");
  await expect(value(/^Supervised/)).toBeFocused();
  await page.evaluate(() => window.dispatchEvent(new Event("decide-first")));
  await expect(value(/^Self-evolving/)).toBeDisabled();

  await page.keyboard.press("ArrowDown");

  await expect(value(/^Review$/)).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page.getByText("The review opened.")).toBeVisible();
  await expect(page.getByRole("listbox")).toHaveCount(0);
  await expect(setting).toHaveText("Supervised");
});

test("the value that is set takes the keyboard when the Review it is on goes", async ({
  page,
}) => {
  await page.goto(fixture("skill-setting-turns-off"));
  const setting = page.getByRole("combobox", { name: "Skill setting" });
  const value = (name: RegExp) => page.getByRole("option", { name });
  await setting.focus();
  await page.keyboard.press("ArrowDown");
  await expect(value(/^Supervised/)).toBeFocused();
  await page.evaluate(() => window.dispatchEvent(new Event("decide-first")));
  await expect(value(/^Self-evolving/)).toBeDisabled();
  await page.keyboard.press("ArrowDown");
  await expect(value(/^Review$/)).toBeFocused();

  await page.evaluate(() => window.dispatchEvent(new Event("decided")));

  await expect(value(/^Review$/)).toHaveCount(0);
  await expect(value(/^Self-evolving/)).toBeEnabled();
  await expect(value(/^Supervised/)).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await expect(value(/^Self-evolving/)).toBeFocused();
});
