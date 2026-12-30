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
  await expect(view.getByTestId("bots-depth-workers")).toHaveCount(0);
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

test("a closed lane opens on a press, and a worker's block in an open lane opens its chat", async ({
  page,
}) => {
  await open(page);
  // By coordinates, on the lane's side face: where its workers are drawn.
  const side = lane(page, RELEASE_BOT).locator("> div").nth(1);
  const closed = await centreOf(side);
  await page.mouse.click(closed.x, closed.y);
  await expect(row(page, RELEASE_BOT)).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByTestId("bots-depth-workers")).toBeVisible();

  const worker = lane(page, RELEASE_BOT)
    .getByTestId("bots-depth-lane-worker")
    .first();
  const workerId = await worker.getAttribute("data-worker-id");
  expect(workerId).not.toBeNull();
  // The block is pressed where it comes to rest, once its lane has grown.
  await worker.evaluate((element) =>
    Promise.all(element.getAnimations().map((animation) => animation.finished)),
  );
  expect(await openedChatIds(page)).not.toContain(workerId);
  await worker.scrollIntoViewIfNeeded();
  const block = await centreOf(worker);
  await page.mouse.click(block.x, block.y);
  await expect.poll(() => openedChatIds(page)).toContain(workerId);
});

for (const from of ["the drawing", "the list", "the tree"] as const) {
  test(`a worker dragged from ${from} opens beside the pane it is dropped on`, async ({
    page,
  }, testInfo) => {
    if (from === "the tree") {
      await openTree(page);
    } else {
      await open(page);
      await row(page, RELEASE_BOT).click();
    }
    const worker =
      from === "the drawing"
        ? lane(page, RELEASE_BOT).getByTestId("bots-depth-lane-worker").first()
        : page.getByTestId("bots-depth-worker").first();
    await worker.evaluate((element) =>
      Promise.all(
        element.getAnimations().map((animation) => animation.finished),
      ),
    );
    await worker.scrollIntoViewIfNeeded();
    const name = (await worker.locator("span").first().textContent()) ?? "";
    expect(name).not.toBe("");
    const before = await layout(page);

    const start = await centreOf(worker);
    await page.mouse.move(start.x, start.y);
    await page.mouse.down();
    await page.mouse.move(start.x + 16, start.y + 6, { steps: 4 });
    await expect(page.getByTestId("drag-overlay-marker")).toContainText(name);
    const pane = await boxOf(page.getByTestId("bots-panel-main"));
    await page.mouse.move(pane.x + pane.width - 20, pane.y + pane.height / 2, {
      steps: 8,
    });
    await expect(page.getByTestId("tile-drop-overlay")).toHaveAttribute(
      "data-position",
      "right",
    );
    await page.screenshot({ path: testInfo.outputPath("dragging.png") });
    // Nothing opens until the release: the press that began the drag is no click.
    expect(await layout(page)).toBe(before);
    await page.mouse.up();

    await expect
      .poll(() => layout(page))
      .toBe(`horizontal(${before} [${name}])`);
  });
}

/** Every line of the tree in order, two spaces deeper under what started it. */
function outline(page: Page): Promise<ReadonlyArray<string>> {
  return page.getByTestId("workers-tree").evaluate((tree) =>
    Array.from(
      tree.querySelectorAll(
        '[data-testid="workers-tree-row"], [data-testid="bots-depth-worker"], [data-testid="workers-tree-archived"]',
      ),
      (line) => {
        let depth = -1;
        for (
          let list = line.closest("ul");
          list !== null && tree.contains(list);
          list = list.parentElement?.closest("ul") ?? null
        )
          depth += 1;
        const name =
          line.querySelector(".truncate")?.textContent ?? line.textContent;
        return "  ".repeat(depth) + name;
      },
    ),
  );
}

async function openTree(page: Page): Promise<void> {
  await open(page);
  await page.getByRole("button", { name: "2D", exact: true }).click();
  await expect(page.getByTestId("workers-tree")).toBeVisible();
  await expect(page.getByTestId("bots-depth-drawing")).toHaveCount(0);
}

const RELEASE_TREE = [
  "Release helper",
  "  Release reviewer",
  "    Changelog checker",
  "      Link validator for every page the release notes mention",
  "        Anchor slug check",
  "  Migration planner",
  "  Dependency audit",
  "  1 archived",
  "  Rollout timing question",
  "    Rollback rehearsal",
];

const DOCS_TREE = [
  "Docs writer",
  "  API reference pass",
  "    Example snippets",
  "      Snippet linter",
  "  Screenshot refresh",
  "  Glossary tidy",
  "  1 archived",
];

test("2D draws every worker under what started it, and is still picked after a reload", async ({
  page,
}, testInfo) => {
  await openTree(page);
  await page.screenshot({ path: testInfo.outputPath("tree.png") });
  const lines = await outline(page);
  const release = lines.indexOf("Release helper");
  expect(lines.slice(release, release + RELEASE_TREE.length)).toEqual(
    RELEASE_TREE,
  );
  const docs = lines.indexOf("Docs writer");
  expect(lines.slice(docs, docs + DOCS_TREE.length)).toEqual(DOCS_TREE);
  expect(lines).toHaveLength(RELEASE_TREE.length + DOCS_TREE.length);

  await page.reload();
  await expect(page.getByTestId("workers-tree")).toBeVisible();
  await page.getByRole("button", { name: "3D", exact: true }).click();
  await expect(page.getByTestId("bots-depth-drawing")).toBeVisible();
  await expect(page.getByTestId("workers-tree")).toHaveCount(0);
});

test("a branch of the tree folds to its count, its archived workers unfold, and both outlast a look at 3D", async ({
  page,
}, testInfo) => {
  await openTree(page);
  const tree = page.getByTestId("workers-tree");
  const release = tree
    .getByRole("listitem")
    .filter({ has: page.locator(`[data-row-id="${RELEASE_BOT}"]`) });
  await tree.getByRole("button", { name: "Under Release reviewer" }).click();
  await expect(tree.getByText("3 workers")).toBeVisible();
  await release.getByTestId("workers-tree-archived").click();
  const expected = [
    "Release helper",
    "  Release reviewer",
    "  Migration planner",
    "  Dependency audit",
    "  1 archived",
    "    Release notes first draft",
    "  Rollout timing question",
    "    Rollback rehearsal",
  ];
  const shown = async () => {
    const lines = await outline(page);
    const from = lines.indexOf("Release helper");
    return lines.slice(from, from + expected.length);
  };
  expect(await shown()).toEqual(expected);
  await page.screenshot({ path: testInfo.outputPath("tree-folded.png") });

  await page.getByRole("button", { name: "3D", exact: true }).click();
  await page.getByRole("button", { name: "2D", exact: true }).click();
  await expect(tree).toBeVisible();
  expect(await shown()).toEqual(expected);
});

test("in the tree a bot lists its workers at the side, and a worker opens its chat", async ({
  page,
}, testInfo) => {
  await openTree(page);
  const tree = page.getByTestId("workers-tree");
  const bot = tree.locator(`[data-row-id="${RELEASE_BOT}"]`);
  await bot.click();
  await expect(bot).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByTestId("bots-depth-workers")).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath("tree-selected.png") });

  expect(await openedChatIds(page)).toEqual([]);
  await tree.getByRole("button", { name: /^Changelog checker/ }).click();
  await expect.poll(() => openedChatIds(page)).toEqual(["wp-changelog"]);
});

function layout(page: Page): Promise<string> {
  return page.evaluate(() => window.__botsPanelProbe?.layout() ?? "");
}

function openedChatIds(page: Page): Promise<ReadonlyArray<string>> {
  return page.evaluate(() => window.__botsPanelProbe?.openedChatIds() ?? []);
}
