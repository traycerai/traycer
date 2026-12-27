import { expect, test, type Page } from "@playwright/test";

import { boxOf, centreOf, fixture, nextFrames } from "./support/fixtures.ts";

// A task's bots in 3D, beside the Bots panel it mirrors, over the Bots panel
// fixture's task: two live bots with workers under them and under a thread,
// some archived. jsdom lays nothing out and applies no transform, so the
// claims here are boxes and hit tests: the list's rows are never covered by a
// lane, a lane grows when its row is selected while the list stays in place,
// the archived block is pressable where it is drawn, and a drawing taller than
// the tile scrolls inside it.
//
// Pictures, saved with the test's output path: a) nothing selected, b) a bot
// selected, c) its archived workers listed.

const RELEASE_BOT = "wp-release-bot";

async function open(page: Page): Promise<void> {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(`${fixture("bots-panel-list")}?depth=1`);
  await expect(page.getByTestId("bots-depth-row").first()).toBeVisible();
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

test("every row of the list takes a press where it is drawn", async ({
  page,
}, testInfo) => {
  await open(page);
  await page.screenshot({ path: testInfo.outputPath("a-at-rest.png") });
  // The room kept for open lanes is scrolled away: the list starts in view.
  const drawing = await boxOf(page.getByTestId("bots-depth-drawing"));
  const top = await boxOf(page.getByTestId("bots-depth-row").first());
  expect(top.y).toBeGreaterThanOrEqual(drawing.y);
  expect(top.y).toBeLessThan(drawing.y + 200);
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
  await expect(page.getByTestId("bots-depth-workers")).toHaveCount(0);
  const place = await boxOf(row(page, RELEASE_BOT));

  await row(page, RELEASE_BOT).click();
  await expect(row(page, RELEASE_BOT)).toHaveAttribute("aria-pressed", "true");
  await expect
    .poll(async () => (await boxOf(side)).width)
    .toBeGreaterThan(resting * 2);
  // The list stays where it was: only the lanes grow.
  expect(await boxOf(row(page, RELEASE_BOT))).toEqual(place);
  await page.screenshot({ path: testInfo.outputPath("b-bot-selected.png") });

  const workers = page.getByTestId("bots-depth-workers");
  const all = await workers.getByTestId("bots-depth-worker").count();
  expect(all).toBeGreaterThan(0);

  // By coordinates: the block must take the press where it is drawn. It
  // stands at the lane's far end, above the top of the tile until scrolled to.
  const archivedBlock = lane(page, RELEASE_BOT).getByTestId(
    "bots-depth-archived",
  );
  await archivedBlock.scrollIntoViewIfNeeded();
  const block = await centreOf(archivedBlock);
  await page.mouse.click(block.x, block.y);
  await expect(
    workers.getByRole("button", { name: /^Archived/ }),
  ).toHaveAttribute("aria-pressed", "true");
  // The bot's one archived worker, and none of its live ones.
  await expect(workers.getByTestId("bots-depth-worker")).toHaveText([
    /Release notes first draft/,
  ]);
  await page.screenshot({ path: testInfo.outputPath("c-archived.png") });

  await page.getByTestId("bots-depth-workers-fold").click();
  await expect(workers).toHaveCount(0);
  await page.getByTestId("bots-depth-workers-unfold").click();
  await expect(workers).toBeVisible();
});

test("a drawing taller than the tile scrolls inside it", async ({ page }) => {
  await open(page);
  await page.setViewportSize({ width: 1440, height: 260 });
  await nextFrames(page, 2);

  const drawing = page.getByTestId("bots-depth-drawing");
  const first = page.getByTestId("bots-depth-row").first();
  const pane = await boxOf(drawing);
  expect(pane.y + pane.height).toBeLessThanOrEqual(260);
  const before = await boxOf(first);

  const scrolled = await drawing.evaluate((element) => {
    const from = element.scrollTop;
    element.scrollTop = element.scrollHeight;
    return element.scrollTop - from;
  });
  expect(scrolled).toBeGreaterThan(0);
  await nextFrames(page, 2);
  expect((await boxOf(first)).y).toBeCloseTo(before.y - scrolled, 0);
});
