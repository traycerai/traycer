import { expect, test, type Page } from "@playwright/test";

import { boxOf, centreOf, fixture, nextFrames } from "./support/fixtures.ts";

// A task's bots in 3D, beside the Bots panel it mirrors, over the Bots panel
// fixture's task: two live bots with workers under them and under a thread,
// some archived. jsdom lays nothing out and applies no transform, so the
// claims here are boxes and hit tests: the list's rows are never covered by a
// lane, a lane grows when its row is selected, and the archived block is
// pressable where it is drawn.
//
// Pictures, saved with the test's output path: a) nothing selected, b) a bot
// selected, c) its archived workers listed.

const RELEASE_BOT = "wp-release-bot";

async function open(page: Page): Promise<void> {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(`${fixture("bots-panel-list")}?depth=1`);
  await expect(page.getByTestId("bots-depth-row").first()).toBeVisible();
  const view = page.getByTestId("bots-depth-view");
  await expect(
    view.getByText("Bots", { exact: true }).locator(".."),
  ).toHaveText(/^Bots\s*2$/);
  await nextFrames(page, 6);
}

function row(page: Page, chatId: string) {
  return page.locator(
    `[data-testid="bots-depth-row"][data-row-id="${chatId}"]`,
  );
}

function lane(page: Page, chatId: string) {
  return page.locator(
    `[data-testid="bots-depth-lane"][data-row-id="${chatId}"]`,
  );
}

test("the 3D view waits for the same bot list as the panel before showing a count", async ({
  page,
}) => {
  await page.goto(`${fixture("bots-panel-list")}?depth=1&inventory=loading`);
  const view = page.getByTestId("bots-depth-view");
  const panel = page.getByTestId("epic-left-panel-section-bots");
  await expect(panel.locator('[aria-busy="true"]')).toBeVisible();
  await expect(view.getByText("Bots", { exact: true })).toBeVisible();
  await expect(view.getByText(/^\d+$/)).toHaveCount(0);
  await expect(view.locator('[aria-busy="true"]')).toBeVisible();
  await expect(
    view.getByText("Select a bot or thread to list its workers."),
  ).toBeVisible();
});

for (const inventory of ["loading", "failed"]) {
  test(`a new task with no recorded bot shows the ${inventory} state in 3D`, async ({
    page,
  }) => {
    await page.goto(
      `${fixture("bots-panel-list")}?depth=1&handoff=1&inventory=${inventory}`,
    );
    const opening = page.getByTestId("task-panel-bot-row");
    await expect(opening).toHaveAttribute("data-chat-id", "opening-bot");
    const view = page.getByTestId("bots-depth-view");
    await expect(view.getByText("Bots", { exact: true })).toBeVisible();
    await expect(view.getByTestId("bots-depth-row")).toHaveCount(0);
    await expect(view.getByText(/^\d+$/)).toHaveCount(0);
    if (inventory === "loading") {
      await expect(view.locator('[aria-busy="true"]')).toBeVisible();
    } else {
      await expect(view.getByText("Couldn’t load all bots.")).toBeVisible();
      await expect(view.locator('[aria-busy="true"]')).toHaveCount(0);
    }
  });
}

test("a confirmed empty bot list shows zero in 3D", async ({ page }) => {
  await page.goto(`${fixture("bots-panel-list")}?depth=1&inventory=empty`);
  const view = page.getByTestId("bots-depth-view");
  await expect(view.getByText("0", { exact: true })).toBeVisible();
  await expect(view.getByTestId("bots-depth-row")).toHaveCount(0);
  await expect(view.locator('[aria-busy="true"]')).toHaveCount(0);
});

test("a failed bot list in 3D never reports an empty task", async ({
  page,
}) => {
  await page.goto(`${fixture("bots-panel-list")}?depth=1&inventory=failed`);
  const view = page.getByTestId("bots-depth-view");
  await expect(view.getByText("Couldn’t load all bots.")).toBeVisible();
  await expect(view.getByText(/^\d+$/)).toHaveCount(0);
  await expect(view.locator('[aria-busy="true"]')).toHaveCount(0);
});

test("every row of the list takes a press where it is drawn", async ({
  page,
}, testInfo) => {
  await open(page);
  await page.screenshot({ path: testInfo.outputPath("a-at-rest.png") });
  const rows = page.getByTestId("bots-depth-row");
  const count = await rows.count();
  expect(count).toBeGreaterThan(2);
  const covered = await rows.evaluateAll(
    (elements) =>
      elements.filter((element) => {
        const box = element.getBoundingClientRect();
        const hit = document.elementFromPoint(
          box.x + box.width / 2,
          box.y + box.height / 2,
        );
        return hit === null || !element.contains(hit);
      }).length,
  );
  expect(covered).toBe(0);
});

test("a selected bot's lanes grow and its workers are listed, archived ones behind their filter", async ({
  page,
}, testInfo) => {
  await open(page);
  const side = lane(page, RELEASE_BOT).locator("> div").nth(1);
  const resting = (await boxOf(side)).width;

  await row(page, RELEASE_BOT).click();
  await expect(row(page, RELEASE_BOT)).toHaveAttribute("aria-pressed", "true");
  await expect
    .poll(async () => (await boxOf(side)).width)
    .toBeGreaterThan(resting * 2);
  await page.screenshot({ path: testInfo.outputPath("b-bot-selected.png") });

  const workers = page.getByTestId("bots-depth-workers");
  const all = await workers.getByTestId("bots-depth-worker").count();
  expect(all).toBeGreaterThan(0);

  // By coordinates: the block must take the press where it is drawn.
  const block = await centreOf(
    lane(page, RELEASE_BOT).getByTestId("bots-depth-archived"),
  );
  await page.mouse.click(block.x, block.y);
  await expect(
    workers.getByRole("button", { name: /^Archived/ }),
  ).toHaveAttribute("aria-pressed", "true");
  // The bot's one archived worker, and none of its live ones.
  await expect(workers.getByTestId("bots-depth-worker")).toHaveText([
    /Release notes first draft/,
  ]);
  await page.screenshot({ path: testInfo.outputPath("c-archived.png") });
});
