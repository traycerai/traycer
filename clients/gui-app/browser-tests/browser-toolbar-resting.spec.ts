import { expect, test } from "@playwright/test";
import { fixture, nextFrames } from "./support/fixtures.ts";

test("the browser address and external action are visible without hover", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(fixture("browser-tile-toolbar-wide"));
  await page.mouse.move(1300, 800);
  await nextFrames(page, 2);
  const address = page.getByRole("textbox", { name: "Browser address" });
  const field = address.locator("xpath=ancestor::fieldset");
  const external = page.getByRole("button", {
    name: "Open in default browser",
  });
  await expect(address).toBeVisible();
  await expect(external).toBeVisible();
  await expect(external).toHaveCSS("opacity", "1");
  expect(
    await field.evaluate((element) => getComputedStyle(element).borderColor),
  ).not.toMatch(/rgba\([^)]*,\s*0\)/);
  await page.screenshot({
    path: test.info().outputPath("browser-toolbar-rest.png"),
  });
});
