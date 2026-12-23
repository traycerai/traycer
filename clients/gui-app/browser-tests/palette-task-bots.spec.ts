import { expect, test } from "@playwright/test";

import { fixture, nextFrames } from "./support/fixtures.ts";

// The command palette lists the open task's live bots under "Bots" and
// leaves out an archived one. The fixture is the real palette shell over a
// task with two live bots and one archived bot.

test.use({
  viewport: { width: 1280, height: 800 },
  colorScheme: "dark",
});

test("typing part of a bot's name lists that bot under Bots and not an archived bot", async ({
  page,
}, testInfo) => {
  await page.goto(fixture("palette-task-bots"));
  const input = page.getByRole("combobox");
  await expect(input).toBeVisible();
  await expect(page.locator("html")).toHaveClass(/\bdark\b/);

  await input.fill("docs");
  await nextFrames(page, 4);

  const group = page.locator("[cmdk-group]").filter({
    has: page.getByText("Bots", { exact: true }),
  });
  await expect(
    group.getByRole("option", { name: /Docs writer/ }),
  ).toBeVisible();
  await expect(
    page.getByRole("option", { name: /Release helper/ }),
  ).toHaveCount(0);
  await page.screenshot({ path: testInfo.outputPath("palette-bots-dark.png") });

  await input.fill("planner");
  await nextFrames(page, 4);
  await expect(
    page.getByRole("option", { name: /Retired planner/ }),
  ).toHaveCount(0);

  await input.fill("");
  await nextFrames(page, 4);
  await expect(group.getByRole("option")).toHaveCount(2);
});

test("a pin that finds every slot taken keeps the palette open and offers the pins with no row", async ({
  page,
}) => {
  const pins = [1, 2, 3, 4, 5].map((n) => `pin=gone:${n}`).join("&");
  await page.goto(`${fixture("palette-task-bots")}?${pins}`);
  const bot = page.getByRole("option", { name: /Docs writer/ });
  await bot.hover();
  await bot.getByRole("button", { name: "Pin command" }).click();

  const missing = page.locator("[cmdk-group]").filter({
    has: page.getByText("Pinned, not available here", { exact: true }),
  });
  await expect(missing.getByRole("option")).toHaveCount(5);
  // Again: this time no row moves away between the press and the click.
  await bot.getByRole("button", { name: "Pin command" }).click();
  await nextFrames(page, 4);
  await expect(missing.getByRole("option")).toHaveCount(5);
  await missing.getByRole("button", { name: "Unpin command" }).first().click();
  await expect(missing.getByRole("option")).toHaveCount(4);

  await bot.hover();
  await bot.getByRole("button", { name: "Pin command" }).click();
  const pinned = page.locator("[cmdk-group]").filter({
    has: page.getByText("Pinned", { exact: true }),
  });
  await expect(
    pinned.getByRole("option", { name: /Docs writer/ }),
  ).toBeVisible();
});

test("the keys' row is never under the heading that stays while a group scrolls", async ({
  page,
}) => {
  await page.setViewportSize({ width: 900, height: 420 });
  await page.goto(fixture("palette-task-bots"));
  await expect(page.getByRole("combobox")).toBeVisible();
  const list = page.getByTestId("command-palette-list");
  for (let step = 0; step < 12; step += 1) {
    await page.keyboard.press("ArrowDown");
  }
  expect(await list.evaluate((element) => element.scrollTop)).toBeGreaterThan(
    0,
  );

  for (let step = 0; step < 12; step += 1) {
    await page.keyboard.press("ArrowUp");
    const covered = await list.evaluate((element) => {
      const row = element.querySelector('[cmdk-item][data-selected="true"]');
      const heading = row
        ?.closest("[cmdk-group]")
        ?.querySelector("[cmdk-group-heading]");
      if (row === null || heading === null || heading === undefined)
        throw new Error("no selected row under a heading");
      return (
        heading.getBoundingClientRect().bottom - row.getBoundingClientRect().top
      );
    });
    expect(covered).toBeLessThanOrEqual(0.5);
  }
});

test("Clear search answers Enter and gives the field back", async ({
  page,
}) => {
  await page.goto(fixture("palette-task-bots"));
  const input = page.getByRole("combobox");
  await input.fill("nothing is called this");
  const clear = page.getByRole("button", { name: "Clear search" }).last();
  await expect(clear).toBeVisible();

  // Past the field's own icon, to the words under it.
  await page.keyboard.press("Tab");
  await page.keyboard.press("Tab");
  await expect(clear).toBeFocused();
  await page.keyboard.press("Enter");

  await expect(input).toBeFocused();
  await expect(input).toHaveValue("");
  await expect(page.getByRole("option").first()).toBeVisible();
});
