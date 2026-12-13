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
// failed worker, b) the filter menu open, c) workers shown three levels deep
// under two bots, d) a failed worker three levels deep, e) Show archived on,
// scrolled to the end.

declare global {
  interface Window {
    __botsPanelProbe?: {
      readonly ready: true;
      readonly view: (showWorkers: boolean, archived: boolean) => void;
      readonly failed: (chatIds: ReadonlyArray<string>) => void;
      readonly reveal: (chatId: string) => void;
      readonly openedChatIds: () => ReadonlyArray<string>;
    };
  }
}

const RELEASE_BOT = "wp-release-bot";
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
      // The failed worker's own row carries its chip, and its bot's marks one
      // Failed label (the chip, or its icon where the marks fold); the other
      // bot has none.
      await expect(
        rowOf(page, "wp-glossary").getByTestId("side-tab-failed-chip"),
      ).toHaveCount(1);
      const label =
        '[data-testid="side-tab-failed-chip"], [data-testid="bot-failed-glyph"]';
      await expect(
        rowOf(page, DOCS_BOT).getByTestId("bot-state-marks").locator(label),
      ).toHaveCount(1);
      await expect(
        rowOf(page, RELEASE_BOT).getByTestId("bot-state-marks").locator(label),
      ).toHaveCount(0);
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
        ["wp-rehearsal", "Rollback rehearsal"],
      ]) {
        const left = await titleLeftOf(rowOf(page, id), title);
        expect(Math.abs(left - reviewer), id).toBeLessThanOrEqual(1);
      }
      // A thread draws no row.
      await expect(rowOf(page, "wp-thread")).toHaveCount(0);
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

      await expect(rowOf(page, "wp-thread")).toHaveCount(0);
      const threadRow = page
        .getByTestId("task-panel-thread-row")
        .filter({ hasText: "Rollout timing question" });
      await expect(threadRow.getByTestId("thread-mark")).toBeVisible();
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
        page.getByTestId("task-panel-archived-bot-row"),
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

  for (const [key, id] of [
    ["Enter", "wp-reviewer"],
    ["Space", "wp-deps"],
  ] as const) {
    test(`opens the worker on ${key} instead of starting a drag`, async ({
      page,
    }) => {
      await open(page, "");
      await setView(page, true, false);

      await rowOf(page, id).focus();
      await page.keyboard.press(key);

      await expect
        .poll(() =>
          page.evaluate(() => window.__botsPanelProbe?.openedChatIds() ?? []),
        )
        .toContain(id);
      await expect(page.locator('[id^="DndLiveRegion"]')).not.toContainText(
        "Picked up",
      );
    });
  }
});

test.describe("a reveal in the phone drawer, 390", () => {
  test.use({ viewport: { width: 390, height: 844 }, colorScheme: "dark" });

  test("highlights the row in the panel the drawer moves to, on the first try", async ({
    page,
  }) => {
    await open(page, "?drawer=1");
    await setView(page, true, false);

    await page.evaluate(() => window.__botsPanelProbe?.reveal("wp-links"));

    const row = page
      .getByTestId("task-panel-view-chats")
      .locator('[data-sidebar-node-id="wp-links"]');
    await expect(row).toHaveAttribute(
      "data-sidebar-reveal-highlighted",
      "true",
    );
    await expect(
      page
        .getByTestId("task-panel-view-bots")
        .locator('[data-sidebar-reveal-highlighted="true"]'),
    ).toHaveCount(0);
  });
});
