import { expect, test, type Locator } from "@playwright/test";
import { fixture, settledLayer } from "./support/fixtures.ts";

async function expectReadable(control: Locator, name: string) {
  // An ellipsis still exposes the full accessible name. Check the ink fits too.
  const label = control.getByText(name);
  await expect(label).toBeVisible();
  const fits = await label.evaluate((span) => {
    const range = document.createRange();
    range.selectNodeContents(span);
    const text = range.getBoundingClientRect();
    const button = span.closest("button");
    if (!button || !text.width) return false;
    return [span, button].every((element) => {
      const box = element.getBoundingClientRect();
      return (
        text.left >= box.left - 1 &&
        text.right <= box.right + 1 &&
        box.left >= 0 &&
        box.right <= window.innerWidth
      );
    });
  });
  expect(fits).toBe(true);
}

test("a long team slug leaves sibling names readable on the phone", async ({
  page,
}) => {
  await page.goto(fixture("phone-environment-picker"));
  const trigger = page.getByTestId("settings-phone-scope-line");
  await expect(trigger).toBeVisible();
  await page.evaluate(() => document.fonts.ready.then(() => undefined));
  let selected = "Engineering 1";
  for (const width of [320, 375]) {
    await page.setViewportSize({ width, height: 720 });
    await expectReadable(trigger, selected);
    await trigger.click();
    const sheet = await settledLayer(page, page.getByRole("dialog"));
    for (const name of ["Engineering 1", "Engineering 2"]) {
      await expectReadable(sheet.getByTestId(name), name);
    }
    selected = selected === "Engineering 1" ? "Engineering 2" : "Engineering 1";
    await sheet.getByTestId(selected).click();
    await expect(sheet).toBeHidden();
    await expectReadable(trigger, selected);
  }
});
