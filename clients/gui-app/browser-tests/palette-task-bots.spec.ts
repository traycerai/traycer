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

test("settles ranked archived titles before showing them and reads the next page on scroll", async ({
  page,
}, testInfo) => {
  await page.goto(`${fixture("palette-task-bots")}?peer=search`);
  const input = page.getByRole("combobox");
  await expect(input).toBeVisible();
  await expect(
    page.getByRole("option", { name: /Retired planner/ }),
  ).toHaveCount(0);
  await input.fill("planner");
  await expect(page.getByText("Searching…")).toBeVisible();
  await expect(page.locator("html")).toHaveAttribute(
    "data-title-search-calls",
    "2",
  );
  await expect(
    page.getByRole("option", { name: /Retired planner/ }),
  ).toHaveCount(0);
  await expect(page.getByText("No commands match.")).toHaveCount(0);
  await page.screenshot({ path: testInfo.outputPath("palette-searching.png") });
  await page.evaluate(() => {
    window.dispatchEvent(new Event("fixture:release-title-search"));
  });
  const hits = page.getByRole("option", { name: /Retired planner/ });
  await expect(hits).toHaveCount(25);
  await expect(hits.first()).toHaveText("Retired planner");
  await expect(hits.last()).toHaveText("Retired planner 24");
  await expect(page.getByText("Archived", { exact: true })).toBeVisible();
  await page.screenshot({
    path: testInfo.outputPath("palette-archived-hits.png"),
  });
  await hits.last().scrollIntoViewIfNeeded();
  await page.getByTestId("command-palette-list").evaluate((list) => {
    list.scrollTop = list.scrollHeight;
  });
  await expect(hits).toHaveCount(27);
  await expect(hits.last()).toHaveText("Retired planner 26");

  await input.fill("interrupted");
  await expect(page.getByText("Search failed.")).toBeVisible();
  await expect(page.getByRole("button", { name: "Retry" })).toBeVisible();
  await expect(page.getByText("No commands match.")).toHaveCount(0);
  await expect(hits).toHaveCount(0);
  await page.screenshot({
    path: testInfo.outputPath("palette-search-incomplete.png"),
  });
});
