import { expect, test, type Locator, type Page } from "@playwright/test";

import { boxOf, nextFrames, type Box } from "./support/fixtures.ts";
import {
  openSkillsSettings,
  PERSONAL_ENVIRONMENT,
} from "./support/skills-settings.ts";

// SETTINGS > SKILLS > INSTALLED WHERE ONE PROVIDER CAN'T BE READ, IN REAL
// CHROME: that is said on a line of its own under the bar (the computer's
// picker, the search, Filter and Group by) and over the table, and nothing
// moves while its Retry reads again. All of it is layout, which jsdom doesn't
// do. In the fixture Codex fails, and answers a Retry as the test says.

const FAILED = "Couldn't read the skills of Codex.";

/** What stands in the bar, in its order. */
function bar(dialog: Locator): readonly Locator[] {
  return [
    dialog.getByTestId("settings-host-switcher"),
    dialog.getByRole("searchbox", { name: "Search installed skills" }),
    dialog.getByRole("button", { name: /^Filter/ }),
    dialog.getByRole("button", { name: /^Group by/ }),
  ];
}

function boxesOf(parts: readonly Locator[]): Promise<Box[]> {
  return Promise.all(parts.map(boxOf));
}

/** Opens Installed on a computer whose Codex can't be read: one provider of two, or all there is. */
async function openInstalled(
  page: Page,
  installed: "failing" | "nothing",
): Promise<Locator> {
  await openSkillsSettings(page, {
    query: `&installed=${installed}`,
    environments: [PERSONAL_ENVIRONMENT],
    pick: { kind: "personal" },
    answers: { list: { skills: [], reviewer: true }, deleted: { skills: [] } },
  });
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("tab", { name: /^Installed/ }).click();
  await expect(dialog.getByRole("button", { name: "Retry" })).toBeVisible();
  await nextFrames(page, 2);
  return dialog;
}

async function answerCodex(page: Page, works: boolean): Promise<void> {
  await page.evaluate(
    (detail) =>
      window.dispatchEvent(new CustomEvent("answer-codex", { detail })),
    works,
  );
}

for (const width of [1600, 1144, 760, 400]) {
  test(`says what can't be read under the bar and over the table, and leaves the bar as it is without it, at ${String(width)}px`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 800 });
    const dialog = await openInstalled(page, "failing");
    const parts = bar(dialog);
    const table = dialog.getByRole("table", { name: "Installed skills" });
    const withLine = await boxesOf(parts);
    const [line, tableBox] = await boxesOf([dialog.getByText(FAILED), table]);

    for (const part of withLine)
      expect(part.y + part.height).toBeLessThanOrEqual(line.y);
    expect(line.x).toBeCloseTo(tableBox.x, 0);
    expect(line.y + line.height).toBeLessThanOrEqual(tableBox.y);

    await dialog.getByRole("button", { name: "Retry" }).click();
    await answerCodex(page, true);
    await expect(dialog.getByText("lint", { exact: true })).toBeVisible();
    await expect(dialog.getByText(FAILED)).toBeHidden();
    expect(await boxesOf(parts)).toEqual(withLine);
  });
}

test("moves nothing while Retry reads again, nor as that fails too", async ({
  page,
}) => {
  await page.setViewportSize({ width: 400, height: 800 });
  const dialog = await openInstalled(page, "failing");
  const retry = dialog.getByRole("button", { name: "Retry" });
  const parts = [
    ...bar(dialog),
    dialog.getByText(FAILED),
    retry,
    dialog.getByRole("table", { name: "Installed skills" }),
  ];
  const before = await boxesOf(parts);

  await retry.click();
  const line = dialog.locator("[aria-busy]").filter({ has: retry });
  await expect(line).toHaveAttribute("aria-busy", "true");
  await nextFrames(page, 2);
  expect(await boxesOf(parts)).toEqual(before);

  await answerCodex(page, false);
  await expect(line).toHaveAttribute("aria-busy", "false");
  await nextFrames(page, 2);
  expect(await boxesOf(parts)).toEqual(before);
});

test("says that nothing could be read at the same place, under the computer's picker", async ({
  page,
}) => {
  const [picker, line] = await openInstalled(page, "failing").then((dialog) =>
    boxesOf([bar(dialog)[0], dialog.getByText(FAILED)]),
  );
  const dialog = await openInstalled(page, "nothing");
  expect(
    await boxesOf([
      bar(dialog)[0],
      dialog.getByText(/^Couldn't read the skills on /),
    ]),
  ).toEqual([picker, { ...line, width: expect.any(Number) }]);
});
