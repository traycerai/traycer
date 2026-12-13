import { expect, test, type Locator, type Page } from "@playwright/test";

import { fixture, nextFrames } from "./support/fixtures.ts";

// The Bots panel with workers under their bots, in the desktop column (1280
// wide) and in the phone's drawer (390 wide), both dark. jsdom lays nothing
// out, so the claims here are boxes: a worker sits one indent in from its
// bot's block and each level one more; the Failed tag is inside its row, not
// clipped, even three levels down at 390; rows never overlap; and the
// scroller reaches the Archived group.
//
// Pictures, saved with the test's output path: a) workers hidden with one
// failed worker, b) the filter menu open, c) workers shown, with thread rows,
// three levels deep under two bots, d) a failed worker three levels deep, e)
// Show archived on, scrolled to the end, f-h) marks, i) selection mode with
// two workers checked, j) one bot folded and the others open, k) the ⋯ menu
// open, l) a search with the workers it matches drawn as the tree's rows.

declare global {
  interface Window {
    __botsPanelProbe?: {
      readonly ready: true;
      readonly view: (showWorkers: boolean, archived: boolean) => void;
      readonly failed: (chatIds: ReadonlyArray<string>) => void;
      readonly reveal: (chatId: string) => void;
      readonly openedChatIds: () => ReadonlyArray<string>;
      readonly threadsOff: () => void;
      readonly revealPending: () => boolean;
    };
  }
}

const RELEASE_BOT = "wp-release-bot";
const NEEDS_YOU = "wp-anchor-check";
const DOCS_BOT = "wp-docs-bot";

async function open(page: Page, query: string): Promise<void> {
  await page.goto(`${fixture("bots-panel-workers")}${query}`);
  await page.waitForFunction(() => window.__botsPanelProbe?.ready === true);
  await expect(page.getByTestId("task-panel-bot-row").first()).toBeVisible();
  await nextFrames(page, 6);
}

async function setView(
  page: Page,
  showWorkers: boolean,
  archived: boolean,
): Promise<void> {
  await page.evaluate(
    ([workers, archivedToo]) =>
      window.__botsPanelProbe?.view(workers, archivedToo),
    [showWorkers, archived] as const,
  );
  await nextFrames(page, 8);
}

async function setFailed(
  page: Page,
  chatIds: ReadonlyArray<string>,
): Promise<void> {
  await page.evaluate((ids) => window.__botsPanelProbe?.failed(ids), chatIds);
  await nextFrames(page, 8);
}

/** The pointer out of the way, so no row shows its hover state in a picture. */
async function park(page: Page): Promise<void> {
  await page.mouse.move(1, 790);
  await nextFrames(page, 4);
}

function rowOf(page: Page, chatId: string): Locator {
  return page.locator(`[data-sidebar-node-id="${chatId}"]`);
}

interface Box {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

async function boxOf(locator: Locator): Promise<Box> {
  await expect(locator).toBeVisible();
  const box = await locator.boundingBox();
  if (box === null) throw new Error(`no layout box for ${locator.toString()}`);
  return box;
}

/**
 * Where a row's content starts: the left edge of its leftmost painted leaf,
 * which is a bot's mascot or a worker's status icon. A row's own box starts
 * at the column's edge whatever its level.
 */
function contentLeftOf(row: Locator): Promise<number> {
  return row.evaluate((element) => {
    const lefts = Array.from(element.querySelectorAll("*"))
      .filter((leaf) => leaf.childElementCount === 0)
      .map((leaf) => leaf.getBoundingClientRect())
      .filter((rect) => rect.width > 0 && rect.height > 0)
      .map((rect) => rect.left);
    return Math.min(...lefts);
  });
}

/** Where a worker's title starts. */
async function titleLeftOf(row: Locator, title: string): Promise<number> {
  return (await boxOf(row.getByText(title, { exact: true }).first())).x;
}

/** The scrolling element the Bots list is drawn in. */
function scrollerOf(page: Page): Locator {
  return page
    .getByTestId("task-panel-bots")
    .locator("xpath=ancestor::*[contains(@class,'overflow-y-auto')][1]");
}

for (const form of [
  { name: "desktop column 1280", width: 1280, height: 800, query: "" },
  { name: "phone drawer 390", width: 390, height: 844, query: "?drawer=1" },
]) {
  test.describe(form.name, () => {
    test.use({
      viewport: { width: form.width, height: form.height },
      colorScheme: "dark",
    });

    test("lists a failed worker under its bot with the workers hidden", async ({
      page,
    }, testInfo) => {
      await open(page, form.query);
      await park(page);

      await expect(rowOf(page, "wp-glossary")).toBeVisible();
      await expect(rowOf(page, "wp-api-ref")).toHaveCount(0);
      await expect(page.getByTestId("side-tab-failed-chip")).toHaveCount(1);
      await page.screenshot({
        path: testInfo.outputPath("a-workers-hidden-one-failed.png"),
      });
    });

    test("opens the filter menu beside the Bots heading", async ({
      page,
    }, testInfo) => {
      await open(page, form.query);
      await page.getByTestId("task-panel-bots-filter").first().click();

      await expect(page.getByRole("menu")).toBeVisible();
      await expect(
        page.getByRole("menuitemcheckbox", { name: "Show workers" }),
      ).toBeVisible();
      await expect(
        page.getByRole("menuitemcheckbox", { name: "Working only" }),
      ).toBeDisabled();
      for (const name of ["Ordering", "Show", "Ownership"]) {
        await expect(
          page.getByRole("menuitem", { name, exact: false }).first(),
        ).toBeVisible();
      }
      await page.screenshot({
        path: testInfo.outputPath("b-filter-menu-open.png"),
      });
    });

    test("sets each worker one indent in from its bot's block, and each level one more", async ({
      page,
    }, testInfo) => {
      await open(page, form.query);
      await setView(page, true, false);
      await park(page);

      for (const chain of [
        [
          [RELEASE_BOT, "Release helper"],
          ["wp-reviewer", "Release reviewer"],
          ["wp-changelog", "Changelog checker"],
          [
            "wp-links",
            "Link validator for every page the release notes mention",
          ],
        ],
        [
          [DOCS_BOT, "Docs writer"],
          ["wp-api-ref", "API reference pass"],
          ["wp-api-examples", "Example snippets"],
          ["wp-api-lint", "Snippet linter"],
        ],
      ]) {
        const [bot, one, two, three] = chain;
        // A worker's content starts in from its bot's block, and each level
        // starts further in by the same step.
        expect(await contentLeftOf(rowOf(page, one[0]))).toBeGreaterThan(
          await contentLeftOf(rowOf(page, bot[0])),
        );
        const titles: number[] = [];
        for (const [id, title] of [one, two, three]) {
          titles.push(await titleLeftOf(rowOf(page, id), title));
        }
        expect(titles[1]).toBeGreaterThan(titles[0]);
        expect(
          Math.abs(titles[2] - titles[1] - (titles[1] - titles[0])),
        ).toBeLessThanOrEqual(1);
      }
      // Siblings, and a thread's worker, share one indent.
      const reviewer = await titleLeftOf(
        rowOf(page, "wp-reviewer"),
        "Release reviewer",
      );
      for (const [id, title] of [
        ["wp-migration", "Migration planner"],
        ["wp-deps", "Dependency audit"],
        ["wp-thread", "Rollout timing question"],
        ["wp-thread-other", "Vendor sign-off question"],
      ]) {
        const left = await titleLeftOf(rowOf(page, id), title);
        expect(Math.abs(left - reviewer), id).toBeLessThanOrEqual(1);
      }
      // A thread's worker sits one level in from the thread's row.
      expect(
        await titleLeftOf(rowOf(page, "wp-rehearsal"), "Rollback rehearsal"),
      ).toBeGreaterThan(reviewer);
      await page.screenshot({
        path: testInfo.outputPath("c-workers-shown-three-levels.png"),
      });
    });

    test("keeps rows apart: none overlaps another or sits over its bot's block", async ({
      page,
    }) => {
      await open(page, form.query);
      await setView(page, true, true);

      // The list measures a row once it is drawn: wait for every gap to
      // settle, and say which pair is still overlapped if one does not.
      await expect
        .poll(async () => {
          const rows = await page
            .locator('[data-testid="task-panel-bots"] [data-sidebar-node-id]')
            .evaluateAll((elements) =>
              elements.map((element) => {
                const rect = element.getBoundingClientRect();
                return {
                  id: element.getAttribute("data-sidebar-node-id") ?? "",
                  top: rect.top,
                  bottom: rect.bottom,
                };
              }),
            );
          if (rows.length <= 10) return `only ${String(rows.length)} rows`;
          for (let index = 1; index < rows.length; index += 1) {
            if (rows[index].top < rows[index - 1].bottom - 0.5) {
              return `${rows[index].id} starts above the end of ${rows[index - 1].id}`;
            }
          }
          return "apart";
        })
        .toBe("apart");
    });

    test("keeps the Failed tag inside a worker's row three levels down", async ({
      page,
    }, testInfo) => {
      await open(page, form.query);
      await setFailed(page, ["wp-links"]);
      await park(page);

      const row = rowOf(page, "wp-links");
      const chip = row.getByTestId("side-tab-failed-chip");
      await expect(chip).toBeVisible();
      const rowBox = await boxOf(row);
      const chipBox = await boxOf(chip);
      expect(chipBox.x).toBeGreaterThanOrEqual(rowBox.x - 0.5);
      expect(chipBox.x + chipBox.width).toBeLessThanOrEqual(
        rowBox.x + rowBox.width + 0.5,
      );
      expect(chipBox.y).toBeGreaterThanOrEqual(rowBox.y - 0.5);
      expect(chipBox.y + chipBox.height).toBeLessThanOrEqual(
        rowBox.y + rowBox.height + 0.5,
      );
      // The row holds nothing wider than itself, so nothing is cut off.
      expect(
        await row.evaluate(
          (element) => element.scrollWidth - element.clientWidth,
        ),
      ).toBeLessThanOrEqual(1);
      // With the workers hidden, it is listed with the rows above it.
      for (const id of [RELEASE_BOT, "wp-reviewer", "wp-changelog"]) {
        await expect(rowOf(page, id)).toBeVisible();
      }
      await page.screenshot({
        path: testInfo.outputPath("d-failed-worker-three-levels-deep.png"),
      });
    });

    test("leads a worker with its harness and a thread with its mark, and ends a working worker's row with dots", async ({
      page,
    }, testInfo) => {
      await open(page, form.query);
      await setView(page, true, false);
      await park(page);

      for (const id of ["wp-thread", "wp-thread-other"]) {
        await expect(
          rowOf(page, id).getByTestId("thread-mark"),
          id,
        ).toBeVisible();
      }
      // A harness's mark and the worker mark lead their rows, before the title.
      for (const [id, title, mark] of [
        ["wp-reviewer", "Release reviewer", "svg"],
        ["wp-changelog", "Changelog checker", "svg"],
        ["wp-migration", "Migration planner", '[data-testid="worker-mark"]'],
      ] as const) {
        const row = rowOf(page, id);
        const markBox = await boxOf(row.locator(mark).first());
        const titleBox = await boxOf(row.getByText(title, { exact: true }));
        expect(markBox.x + markBox.width).toBeLessThanOrEqual(titleBox.x + 0.5);
        expect(markBox.width).toBeGreaterThan(8);
      }
      // A working worker's dots end its row, after its title.
      const working = rowOf(page, "wp-changelog");
      const dots = await boxOf(working.locator(".working-dots"));
      const workingTitle = await boxOf(
        working.getByText("Changelog checker", { exact: true }),
      );
      const workingRow = await boxOf(working);
      expect(dots.x).toBeGreaterThanOrEqual(workingTitle.x);
      expect(dots.x + dots.width).toBeLessThanOrEqual(
        workingRow.x + workingRow.width + 0.5,
      );
      await page.screenshot({
        path: testInfo.outputPath("f-marks-workers-shown-thread-working.png"),
      });
    });

    test("shows a failed worker's marks under its bot with the workers hidden", async ({
      page,
    }, testInfo) => {
      await open(page, form.query);
      await park(page);

      const row = rowOf(page, "wp-glossary");
      await expect(row.getByTestId("side-tab-failed-chip")).toBeVisible();
      await expect(row.locator("svg").first()).toBeVisible();
      await page.screenshot({
        path: testInfo.outputPath("g-marks-workers-hidden-one-failed.png"),
      });
    });

    test("shows a failed worker three levels deep with its marks, the rows above it open", async ({
      page,
    }, testInfo) => {
      await open(page, form.query);
      await setView(page, true, false);
      await setFailed(page, ["wp-links"]);
      await park(page);

      await expect(
        rowOf(page, "wp-links").getByTestId("side-tab-failed-chip"),
      ).toBeVisible();
      await page.screenshot({
        path: testInfo.outputPath("h-marks-failed-three-levels-deep.png"),
      });
    });

    test("folds one bot by its chevron, hiding its rows and leaving the others open", async ({
      page,
    }, testInfo) => {
      await open(page, form.query);
      await setView(page, true, false);
      await park(page);
      const chevron = page
        .getByTestId("bots-block-fold")
        .filter({ has: rowOf(page, RELEASE_BOT) })
        .locator('span[aria-hidden="true"]')
        .first();

      await chevron.click();

      for (const id of ["wp-reviewer", "wp-thread", "wp-deps"]) {
        await expect(rowOf(page, id), id).toHaveCount(0);
      }
      await expect(rowOf(page, "wp-api-ref")).toBeVisible();
      await expect(
        page.getByTestId("task-panel-bot-row").first(),
      ).toBeVisible();
      await park(page);
      await page.screenshot({
        path: testInfo.outputPath("j-one-bot-folded-others-open.png"),
      });

      await chevron.click();
      await expect(rowOf(page, "wp-reviewer")).toBeVisible();
    });

    test("opens the ⋯ menu beside the filter, with its five items", async ({
      page,
    }, testInfo) => {
      await open(page, form.query);
      await setView(page, true, false);
      await park(page);

      await page.getByTestId("epic-sidebar-more-chats").first().click();

      const menu = page.getByRole("menu");
      await expect(menu).toBeVisible();
      await expect(menu.getByRole("menuitem")).toHaveText([
        "Search workers",
        "Add agent",
        "Agent office",
        "Collapse all",
        "Select workers",
      ]);
      await page.screenshot({
        path: testInfo.outputPath("k-more-menu-open.png"),
      });
    });

    test("takes Search workers to the search box and leaves the focus there", async ({
      page,
    }) => {
      await open(page, form.query);

      await page.getByTestId("epic-sidebar-more-chats").first().click();
      await page.getByRole("menuitem", { name: "Search workers" }).click();

      const field = page.getByTestId("task-panel-bots-search-input");
      await expect(field).toBeVisible();
      await expect(field).toBeFocused();
    });

    test("folds every bot and worker from Collapse all", async ({ page }) => {
      await open(page, form.query);
      // A failed worker holds its bot open, so none has failed here.
      await setFailed(page, []);
      await setView(page, true, false);

      await page.getByTestId("epic-sidebar-more-chats").first().click();
      await page.getByRole("menuitem", { name: "Collapse all" }).click();

      await expect(rowOf(page, "wp-reviewer")).toHaveCount(0);
      await expect(rowOf(page, "wp-api-ref")).toHaveCount(0);
      await expect(page.getByTestId("task-panel-bot-row")).toHaveCount(2);
    });

    test("draws the workers that match a search as the tree's rows under the bots that hold them", async ({
      page,
    }, testInfo) => {
      await open(page, form.query);
      await page.getByTestId("task-panel-bots-search-input").fill("check");
      await nextFrames(page, 8);

      for (const id of [
        RELEASE_BOT,
        "wp-reviewer",
        "wp-changelog",
        NEEDS_YOU,
      ]) {
        await expect(rowOf(page, id), id).toBeVisible();
      }
      await expect(rowOf(page, DOCS_BOT)).toHaveCount(0);
      await expect(rowOf(page, "wp-deps")).toHaveCount(0);
      await park(page);
      await page.screenshot({
        path: testInfo.outputPath("l-search-with-tree-matches.png"),
      });
    });

    for (const [chatId, label, threadsOff] of [
      ["wp-thread", "a thread the person started, with Threads off", true],
      [
        "wp-thread-other",
        "a thread another person started, with Threads off",
        true,
      ],
      [
        "wp-arch-empty",
        "an archived bot with no rows, with Show archived off",
        false,
      ],
      ["wp-arch-thread", "an archived thread, with Show archived off", false],
    ] as const) {
      test(`reveals ${label}: the row is drawn, flashed, and the request cleared`, async ({
        page,
      }) => {
        await open(page, form.query);
        if (threadsOff) {
          await page.evaluate(() => window.__botsPanelProbe?.threadsOff());
          await nextFrames(page, 4);
        }

        await page.evaluate(
          (id) => window.__botsPanelProbe?.reveal(id),
          chatId,
        );

        const flashed = page.locator(
          `[data-sidebar-node-id="${chatId}"][data-sidebar-reveal-highlighted="true"]`,
        );
        await expect(flashed).toBeVisible();
        await expect(flashed).toBeInViewport();
        await expect
          .poll(() =>
            page.evaluate(() => window.__botsPanelProbe?.revealPending()),
          )
          .toBe(false);
      });
    }

    test("scrolls to the Archived group's last row", async ({
      page,
    }, testInfo) => {
      await open(page, form.query);
      await setView(page, true, true);
      const listBox = await boxOf(scrollerOf(page));
      await page.mouse.move(
        listBox.x + listBox.width / 2,
        listBox.y + listBox.height / 2,
      );
      // The list measures rows as they come into view, so it ends further
      // down than it first said: wheel until nothing is left below.
      await expect
        .poll(async () => {
          await page.mouse.wheel(0, 2000);
          await nextFrames(page, 4);
          return scrollerOf(page).evaluate(
            (element) =>
              element.scrollHeight - element.clientHeight - element.scrollTop,
          );
        })
        .toBeLessThanOrEqual(1);

      const last = rowOf(page, "wp-triage-b");
      await expect(last).toBeVisible();
      const scroller = await boxOf(scrollerOf(page));
      const lastBox = await boxOf(last);
      expect(lastBox.y + lastBox.height).toBeLessThanOrEqual(
        scroller.y + scroller.height + 0.5,
      );
      expect(
        await scrollerOf(page).evaluate(
          (element) =>
            element.scrollHeight - element.clientHeight - element.scrollTop,
        ),
      ).toBeLessThanOrEqual(1);
      await expect(
        page.getByTestId("task-panel-archived-bot-row").last(),
      ).toBeVisible();
      await park(page);
      await page.screenshot({
        path: testInfo.outputPath("e-show-archived-scrolled-to-end.png"),
      });
    });
  });
}

test.describe("a worker row's keyboard, desktop column 1280", () => {
  test.use({ viewport: { width: 1280, height: 800 }, colorScheme: "dark" });

  test("opens the worker on Enter instead of starting a drag", async ({
    page,
  }) => {
    await open(page, "");
    await setView(page, true, false);

    await rowOf(page, "wp-reviewer").focus();
    await page.keyboard.press("Enter");

    await expect
      .poll(() =>
        page.evaluate(() => window.__botsPanelProbe?.openedChatIds() ?? []),
      )
      .toContain("wp-reviewer");
    await expect(page.locator('[id^="DndLiveRegion"]')).not.toContainText(
      "Picked up",
    );
  });

  test("lifts the worker on Space, and opens nothing", async ({ page }) => {
    await open(page, "");
    await setView(page, true, false);

    await rowOf(page, "wp-deps").focus();
    await page.keyboard.press("Space");

    // The pick-up is announced, then the move over the row's own drop area.
    await expect(page.locator('[id^="DndLiveRegion"]')).toContainText(
      /Picked up|was moved over/,
    );
    expect(
      await page.evaluate(() => window.__botsPanelProbe?.openedChatIds() ?? []),
    ).toEqual([]);
  });

  test("opens the search with a key typed on a focused worker row", async ({
    page,
  }) => {
    await open(page, "");
    await setView(page, true, false);

    await rowOf(page, "wp-reviewer").focus();
    await page.keyboard.press("p");

    const field = page.getByTestId("task-panel-bots-search-input");
    await expect(field).toHaveValue("p");
    await expect(field).toBeFocused();
  });
});

test.describe("a reveal in the phone drawer, 390", () => {
  test.use({ viewport: { width: 390, height: 844 }, colorScheme: "dark" });

  test("highlights the worker in Bots on the first try, from the Threads panel", async ({
    page,
  }) => {
    await open(page, "?drawer=1");
    await page.getByRole("tab", { name: /Threads/ }).click();
    await expect(page.getByTestId("task-panel-view-threads")).toBeVisible();

    await page.evaluate(() => window.__botsPanelProbe?.reveal("wp-links"));

    await expect(
      page
        .getByTestId("task-panel-view-bots")
        .locator('[data-sidebar-node-id="wp-links"]'),
    ).toHaveAttribute("data-sidebar-reveal-highlighted", "true");
  });
});

test.describe("Select workers in the desktop column, 1280", () => {
  test.use({ viewport: { width: 1280, height: 800 }, colorScheme: "dark" });

  test("checks workers, selects all drawn ones without a bot, and Cancel returns the filter", async ({
    page,
  }, testInfo) => {
    await open(page, "");
    await setView(page, true, false);
    await park(page);

    await page.getByTestId("epic-sidebar-more-chats").click();
    await page.getByTestId("task-panel-bots-select-workers").click();
    const count = page.getByTestId("epic-sidebar-artifact-selection-count");
    await expect(count).toHaveText("0 selected");
    await expect(page.getByTestId("task-panel-bots-filter")).toHaveCount(0);
    await expect(page.getByTestId("epic-sidebar-more-chats")).toHaveCount(0);

    await page.getByTestId("epic-sidebar-select-wp-reviewer").check();
    await page.getByTestId("epic-sidebar-select-wp-deps").check();
    await expect(count).toHaveText("2 selected");
    await park(page);
    await page.screenshot({
      path: testInfo.outputPath("i-selection-mode-two-checked.png"),
    });

    await page.getByRole("button", { name: "Select all" }).click();
    const workers = await page
      .locator('[data-testid="task-panel-bots"] [data-sidebar-node-id]')
      .evaluateAll((elements) =>
        elements
          .filter(
            (element) =>
              element.closest('[data-testid="task-panel-bot-row"]') === null &&
              element.getAttribute("data-testid") !== "task-panel-bot-row",
          )
          .map((element) => element.getAttribute("data-sidebar-node-id") ?? ""),
      );
    expect(workers.length).toBeGreaterThan(5);
    await expect(count).toHaveText(`${String(workers.length)} selected`);
    for (const id of workers) {
      await expect(page.getByTestId(`epic-sidebar-select-${id}`)).toBeChecked();
    }
    await expect(
      page.getByTestId("task-panel-bot-row").locator("input[type=checkbox]"),
    ).toHaveCount(0);
    await expect(
      page.getByTestId(`epic-sidebar-select-${RELEASE_BOT}`),
    ).toHaveCount(0);

    await page.getByRole("button", { name: "Cancel selection" }).click();
    await expect(page.getByTestId("task-panel-bots-filter")).toBeVisible();
    await expect(page.getByTestId("epic-sidebar-more-chats")).toBeVisible();
    await expect(count).toHaveCount(0);
  });
});

test.describe("Select workers in the phone drawer, 390", () => {
  test.use({ viewport: { width: 390, height: 844 }, colorScheme: "dark" });

  test("is in the ⋯ menu beside the Bots heading, and its selection actions take the heading", async ({
    page,
  }) => {
    await open(page, "?drawer=1");
    await setView(page, true, false);

    await page.getByTestId("epic-sidebar-more-chats").first().click();
    await page.getByTestId("task-panel-bots-select-workers").click();

    const count = page.getByTestId("epic-sidebar-artifact-selection-count");
    await expect(count).toHaveText("0 selected");
    await page.getByTestId("epic-sidebar-select-wp-reviewer").check();
    await expect(count).toHaveText("1 selected");
    await page.getByRole("button", { name: "Cancel selection" }).click();
    await expect(count).toHaveCount(0);
  });
});

test.describe("the filter in the phone drawer, 390", () => {
  test.use({ viewport: { width: 390, height: 844 }, colorScheme: "dark" });

  test("offers no Select workers", async ({ page }) => {
    await open(page, "?drawer=1");
    await page.getByTestId("task-panel-bots-filter").first().click();

    await expect(
      page.getByRole("menuitemcheckbox", { name: "Show workers" }),
    ).toBeVisible();
    await expect(
      page.getByTestId("task-panel-bots-select-workers"),
    ).toHaveCount(0);
  });
});

test.describe("search for a teammate's worker, desktop column 1280", () => {
  test.use({ viewport: { width: 1280, height: 800 }, colorScheme: "dark" });

  test("shows a cloud worker that matches by title in the tree, under its bot", async ({
    page,
  }) => {
    await open(page, "?teammate=search");
    await page.getByTestId("task-panel-bots-search-input").fill("Pelican");
    await nextFrames(page, 8);

    const worker = page.getByTestId("epic-sidebar-cloud-item-wp-their-worker");
    await expect(worker).toBeVisible();
    const bot = page
      .getByTestId("task-panel-teammate-bot-row")
      .filter({ hasText: "Dana's helper" });
    await expect(bot).toBeVisible();
    const botBox = await boxOf(bot);
    const workerBox = await boxOf(worker);
    expect(workerBox.y).toBeGreaterThan(botBox.y + botBox.height - 1);
    await expect(page.getByText("Without a bot", { exact: true })).toHaveCount(
      0,
    );
  });
});
