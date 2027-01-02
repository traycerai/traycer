import { expect, test, type Locator, type Page } from "@playwright/test";

import { fixture, nextFrames } from "./support/fixtures.ts";

// The Bots panel in the desktop column (1280 wide) and in the phone's drawer
// (390 wide), both dark: bots and the threads each person started under them,
// and, after the optional filter is picked, workers under its own bots.
// jsdom lays nothing out, so the claims here are boxes: rows never overlap,
// the filter menu holds its one item inside the screen, and the scroller
// reaches the Archived group.
//
// Pictures, saved with the test's output path: a) Show archived off, b) the
// filter menu open, c) Show archived on, scrolled to the end.

declare global {
  interface Window {
    __botsResizeSuspense?: { suspend: () => void; resume: () => void };
    __botsResizeReveal?: (chatId: string) => void;
    __botsPanelProbe?: {
      readonly ready: true;
      readonly archive: (view: "unarchived" | "all" | "archived") => void;
      readonly releaseArchiveCounts: () => void;
      readonly rename: (chatId: string, title: string) => void;
      readonly setArchived: (chatId: string, archived: boolean) => void;
      readonly archivePageSize: (offset: number) => number | null;
      readonly failed: (chatIds: ReadonlyArray<string>) => void;
      readonly reveal: (chatId: string) => void;
      readonly openedChatIds: () => ReadonlyArray<string>;
      readonly dragStarts: () => number;
      readonly menuStarts: () => number;
      readonly layout: () => string;
    };
  }
}

const RELEASE_BOT = "wp-release-bot";
const DOCS_BOT = "wp-docs-bot";
const TRIAGE_BOT = "wp-triage-bot";

/** Every worker of the fixture task, live and archived. */
const WORKERS = [
  "wp-reviewer",
  "wp-changelog",
  "wp-links",
  "wp-anchor-check",
  "wp-migration",
  "wp-deps",
  "wp-rehearsal",
  "wp-api-ref",
  "wp-api-examples",
  "wp-api-lint",
  "wp-screens",
  "wp-glossary",
  "wp-old-notes",
  "wp-old-glossary",
  "wp-triage-a",
  "wp-triage-b",
];

async function open(page: Page, query: string): Promise<void> {
  await page.goto(`${fixture("bots-panel-list")}${query}`);
  await page.waitForFunction(() => window.__botsPanelProbe?.ready === true);
  const lastRootFocus = new URLSearchParams(query).get("lastRootFocus") === "1";
  if (lastRootFocus) {
    await expect(page.getByTestId("task-panel-bots-search-bar")).toBeVisible();
    await expect(
      page.getByTestId("task-panel-bots-filter").first(),
    ).toBeVisible();
  } else {
    await expect(page.getByTestId("task-panel-bot-row").first()).toBeVisible();
  }
  await nextFrames(page, 6);
}

async function setArchive(
  page: Page,
  view: "unarchived" | "all" | "archived",
): Promise<void> {
  await page.evaluate((next) => window.__botsPanelProbe?.archive(next), view);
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

function workerRowOf(page: Page, chatId: string): Locator {
  return page.locator(
    `[data-testid="task-panel-worker-row"][data-chat-id="${chatId}"]`,
  );
}

/** The "…" of a worker's row. */
function workerMoreOf(page: Page, title: string): Locator {
  return page.getByRole("button", {
    name: `Worker actions for ${title}`,
    exact: true,
  });
}

async function dismissFilter(page: Page, filter: Locator): Promise<void> {
  const listener = await filter.evaluateHandle((trigger) => ({
    restored: new Promise<void>((resolve) =>
      trigger.addEventListener("focus", () => resolve(), { once: true }),
    ),
  }));
  await page.keyboard.press("Escape");
  await listener.evaluate(({ restored }) => restored);
  await listener.dispose();
}

async function setShowWorkers(page: Page, on: boolean): Promise<void> {
  const filter = page.getByTestId("task-panel-bots-filter").first();
  await filter.click();
  const item = page.getByRole("menuitemcheckbox", { name: "Show workers" });
  if ((await item.getAttribute("aria-checked")) !== String(on))
    await item.click();
  if (await page.getByRole("menu").count()) await dismissFilter(page, filter);
}

interface TouchOutcomes {
  readonly dragStarts: number;
  readonly menuStarts: number;
  readonly openedChatIds: ReadonlyArray<string>;
}

async function touchOutcomes(page: Page): Promise<TouchOutcomes> {
  return page.evaluate(() => {
    const probe = window.__botsPanelProbe;
    if (probe === undefined) throw new Error("Bots touch probe is missing");
    return {
      dragStarts: probe.dragStarts(),
      menuStarts: probe.menuStarts(),
      openedChatIds: probe.openedChatIds(),
    };
  });
}

interface Box {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

async function holdAndMoveTouch(page: Page, locator: Locator): Promise<void> {
  const target = await boxOf(locator);
  const touch = await page.context().newCDPSession(page);
  const x = target.x + target.width / 2;
  const y = target.y + target.height / 2;
  try {
    await touch.send("Input.dispatchTouchEvent", {
      type: "touchStart",
      touchPoints: [{ x, y, id: 1 }],
    });
    // The row's long-press menu/drag threshold is 700ms; exceed it before moving.
    await page.clock.runFor(850);
    await touch.send("Input.dispatchTouchEvent", {
      type: "touchMove",
      touchPoints: [{ x: x + 14, y: y + 2, id: 1 }],
    });
    await touch.send("Input.dispatchTouchEvent", {
      type: "touchEnd",
      touchPoints: [],
    });
  } finally {
    await touch.detach();
  }
}

async function boxOf(locator: Locator): Promise<Box> {
  await expect(locator).toBeVisible();
  const box = await locator.boundingBox();
  if (box === null) throw new Error(`no layout box for ${locator.toString()}`);
  return box;
}

/** The scrolling element the Bots list is drawn in. */
function scrollerOf(page: Page): Locator {
  return page
    .getByTestId("task-panel-bots")
    .locator("xpath=ancestor::*[contains(@class,'overflow-y-auto')][1]");
}

function liveRowPositions(page: Page) {
  return page.getByTestId("task-panel-bots").evaluate((panel) => {
    let archiveHeight = 0;
    const origin = panel.getBoundingClientRect().top;
    const rows: { key: string; top: number; left: number }[] = [];
    for (const row of panel.querySelectorAll<HTMLElement>("[data-row-key]")) {
      const key = row.dataset.rowKey ?? "";
      const box = row.getBoundingClientRect();
      if (row.hasAttribute("data-empty-row-can-collapse")) {
        archiveHeight += box.height;
        continue;
      }
      if (!/^(bot|worker|thread):/.test(key)) continue;
      const body = row.querySelector("[data-chat-id], [data-sidebar-node-id]");
      if (body === null) continue;
      rows.push({
        key,
        top: Math.round(box.top - origin - archiveHeight),
        left: Math.round(body.getBoundingClientRect().left),
      });
    }
    return rows;
  });
}

test("scrolls a long archive without unloading its archived bot or hiding its thread workers", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await open(page, "?archiveWindows=1&archiveNesting=1");
  await setShowWorkers(page, true);
  await setArchive(page, "all");
  await page.getByRole("button", { name: "Archived 81", exact: true }).click();
  const triage = page.getByRole("button", {
    name: "Triage helper",
    exact: true,
  });
  await expect(triage).toHaveCount(1);
  const threads = page.getByRole("button", {
    name: "120 archived threads",
    exact: true,
  });
  await threads.click();
  const firstThread = page.getByRole("button", {
    name: /^Triage check 120 with a long conversation title/,
  });
  await expect(firstThread).toBeVisible();
  await page
    .getByRole("button", { name: /^Show workers of Triage check 120/ })
    .click();
  await expect(workerRowOf(page, "triage-review-worker")).toHaveCount(1);
  await page
    .getByRole("button", { name: /^Hide workers of Triage check 120/ })
    .click();

  const scroller = scrollerOf(page);
  const before = await scroller.evaluate((element) => element.scrollTop);
  const distance = (await boxOf(firstThread)).y - (await boxOf(scroller)).y;
  await scroller.evaluate(
    (element, offset) => {
      element.scrollTop += offset;
    },
    distance + 70 * 29 - 40,
  );
  await expect(
    page.getByRole("button", { name: "Triage check 50", exact: true }),
  ).toBeInViewport();
  await scroller.evaluate((element, offset) => {
    element.scrollTop = offset;
  }, before);
  await expect(triage).toHaveCount(1);
  await expect(threads).toHaveAttribute("aria-expanded", "true");
});

test("scrolls a long archive through its last slot in a tall panel", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 1120 });
  await open(page, "?archiveWindows=1&archiveThreadTail=1");
  await setArchive(page, "all");
  await page.getByRole("button", { name: "73 archived threads" }).click();
  await expect(
    page.getByRole("button", { name: "Release check 073", exact: true }),
  ).toBeVisible();
  await scrollerOf(page).evaluate((element) => {
    element.scrollTop = element.scrollHeight - element.clientHeight;
  });
  await expect(
    page.getByRole("button", { name: "Release check 001", exact: true }),
  ).toBeInViewport();
});

test("scrolls a long archive through growth and an empty tail with its heading away", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await open(page, "?archiveWindows=1&archiveThreadTail=72");
  await setArchive(page, "all");
  const disclosure = page.getByRole("button", { name: "72 archived threads" });
  await expect(disclosure).toBeVisible();
  await disclosure.click();
  await expect(
    page.getByRole("button", { name: "Release check 072", exact: true }),
  ).toBeVisible();
  await page.getByTestId("bots-panel-main").click();

  const scroller = scrollerOf(page);
  const bottom = () =>
    scroller.evaluate((element) => {
      element.scrollTop = element.scrollHeight;
    });
  await bottom();
  const last = page.getByRole("button", {
    name: "Release check 001",
    exact: true,
  });
  await expect(last).toBeInViewport();
  await expect(disclosure).toHaveCount(0);

  await page.evaluate(() =>
    window.__botsPanelProbe?.setArchived("archive-review-thread-72", true),
  );
  await expect
    .poll(async () => {
      await bottom();
      return page.evaluate(() => window.__botsPanelProbe?.archivePageSize(72));
    })
    .toBe(1);
  await expect(last).toBeInViewport();
  await expect(
    page.getByRole("button", { name: "73 archived threads" }),
  ).toHaveCount(0);

  await page.evaluate(() =>
    window.__botsPanelProbe?.setArchived("archive-review-thread-72", false),
  );
  await expect
    .poll(() =>
      page.evaluate(() => window.__botsPanelProbe?.archivePageSize(72)),
    )
    .toBe(0);
  await expect(
    page.getByTestId("task-panel-archive-window-loading"),
  ).toHaveCount(0);
  await page.evaluate(() => window.__botsPanelProbe?.releaseArchiveCounts());
  await expect(last).toBeInViewport();
});

test("archive windows in overscan do not move the visible live rows when refreshed", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 360 });
  await open(page, "?archiveWindows=1");
  await setShowWorkers(page, true);
  await setArchive(page, "all");
  await page
    .getByRole("button", { name: "1 archived worker", exact: true })
    .first()
    .click();
  const archived = workerRowOf(page, "wp-old-glossary");
  await expect(archived).toBeVisible();
  const live = page.getByRole("button", {
    name: "Release helper",
    exact: true,
  });
  const scroller = scrollerOf(page);
  const archivedBox = await boxOf(archived);
  const offset =
    archivedBox.y + archivedBox.height - (await boxOf(scroller)).y + 1;
  await scroller.evaluate((element, distance) => {
    element.scrollTop += distance;
  }, offset);
  await nextFrames(page, 6);

  const before = await boxOf(live);
  await expect(live).toBeInViewport();
  const offscreen = await boxOf(archived);
  expect(offscreen.y + offscreen.height).toBeLessThanOrEqual(
    (await boxOf(scroller)).y,
  );
  await page.evaluate(() =>
    window.__botsPanelProbe?.rename(
      "wp-old-glossary",
      "Earlier glossary import",
    ),
  );
  await expect(archived).toHaveAccessibleName("Earlier glossary import");
  await nextFrames(page, 6);
  expect(Math.abs((await boxOf(live)).y - before.y)).toBeLessThan(1);
});

test("archive windows in the sidebar preserve raw offsets past retained bots", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 720 });
  await open(page, "?archiveWindows=1&archiveNesting=1&keepArchiveBots=1");
  await setShowWorkers(page, true);
  await setArchive(page, "all");
  const scroller = scrollerOf(page);
  const moveToEnd = () =>
    scroller.evaluate((element) => {
      element.scrollTop = element.scrollHeight;
    });
  await moveToEnd();
  const retained = page.locator(
    '[data-testid="task-panel-archived-bot-row"][data-chat-id="archive-review-bot-71"]',
  );
  await expect(retained.getByText("1 thread", { exact: true })).toHaveCount(1);
  await page.getByRole("button", { name: "Archived 9", exact: true }).click();
  await moveToEnd();
  await expect(
    page
      .locator('[data-archive-chat^="archive-review-bot-"]')
      .getByRole("button", {
        name: /^Older bot /,
      }),
  ).toHaveCount(8);
});

test("closed archive groups preserve the legacy live row layout and scroll anchor", async ({
  page,
}, testInfo) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await open(page, "?archiveWindows=legacy&theme=light");
  await setShowWorkers(page, true);
  await expect(workerRowOf(page, "wp-deps")).toBeVisible();
  const legacy = await liveRowPositions(page);
  expect(legacy.length).toBeGreaterThan(8);
  await testInfo.attach("legacy-live-row-positions", {
    body: JSON.stringify(legacy),
    contentType: "application/json",
  });
  await page.getByTestId("bots-panel-main").click();
  await park(page);
  await page.screenshot({ path: testInfo.outputPath("legacy-live-rows.png") });

  await open(page, "?archiveWindows=1&theme=light&holdArchiveCounts=1");
  await setShowWorkers(page, true);
  await setArchive(page, "all");
  const threads = page.getByRole("button", { name: "320 archived threads" });
  await expect(threads).toHaveCount(0);
  await expect.poll(() => liveRowPositions(page)).toEqual(legacy);

  const scroller = scrollerOf(page);
  await page.setViewportSize({ width: 1280, height: 300 });
  await nextFrames(page, 6);
  await scroller.evaluate((element) => {
    element.scrollTop = 200;
  });
  await nextFrames(page, 6);
  const anchor = workerRowOf(page, "wp-deps");
  const before = await boxOf(anchor);
  const previousScroll = await scroller.evaluate(
    (element) => element.scrollTop,
  );
  expect(previousScroll).toBeGreaterThan(0);
  const pendingGroup = page.locator(
    '[data-row-key="archive-window:workers:wp-docs-bot"]',
  );
  expect(
    await pendingGroup.evaluate(
      (element) => element.getBoundingClientRect().top,
    ),
  ).toBeLessThan((await boxOf(scroller)).y);
  await page.evaluate(() => window.__botsPanelProbe?.releaseArchiveCounts());
  await expect(threads).toHaveAttribute("aria-expanded", "false");
  await nextFrames(page, 6);
  expect(
    await scroller.evaluate((element) => element.scrollTop),
  ).toBeGreaterThan(previousScroll);
  expect(Math.abs((await boxOf(anchor)).y - before.y)).toBeLessThan(1);

  await page.setViewportSize({ width: 1280, height: 800 });
  await scroller.evaluate((element) => {
    element.scrollTop = 0;
  });
  await nextFrames(page, 6);
  await expect.poll(() => liveRowPositions(page)).toEqual(legacy);
  await page.getByTestId("bots-panel-main").click();
  await park(page);
  await page.screenshot({ path: testInfo.outputPath("closed-live-rows.png") });
});

for (const view of [
  { name: "desktop light", width: 1280, height: 800, query: "&theme=light" },
  { name: "phone dark", width: 390, height: 844, query: "&drawer=1" },
]) {
  test(`archive windows in the ${view.name} Bots panel`, async ({
    page,
  }, testInfo) => {
    await page.setViewportSize({ width: view.width, height: view.height });
    await open(page, `?archiveWindows=1${view.query}`);
    await setArchive(page, "all");
    const threads = page.getByRole("button", { name: "320 archived threads" });
    const firstThread = page.getByRole("button", {
      name: "Release check 320",
      exact: true,
    });
    await expect(threads).toHaveAttribute("aria-expanded", "false");
    await expect(firstThread).toHaveCount(0);
    await park(page);
    await page.screenshot({ path: testInfo.outputPath("threads-closed.png") });

    await threads.click();
    await expect(
      page.getByTestId("task-panel-archive-window-loading").first(),
    ).toBeVisible();
    await page.screenshot({ path: testInfo.outputPath("threads-loading.png") });
    await expect(firstThread).toBeInViewport();
    await expect(firstThread).toHaveCount(1);
    await park(page);
    await page.screenshot({ path: testInfo.outputPath("threads-open.png") });

    const scroller = scrollerOf(page);
    const previousTop = await scroller.evaluate((element) => {
      const top = element.scrollTop;
      element.scrollTop += 230 * 29;
      return top;
    });
    const archivedWindowRows = page.locator(
      '[data-archive-chat^="archive-review-thread-"]',
    );
    await expect
      .poll(async () => {
        const rows = await archivedWindowRows.evaluateAll((elements) =>
          elements.map((element) => {
            const id = element.getAttribute("data-archive-chat") ?? "";
            const button = element.querySelector(
              'button[data-testid="task-panel-archived-thread-row"]',
            );
            if (button === null) return null;
            const box = button.getBoundingClientRect();
            return { id, top: box.top, bottom: box.bottom };
          }),
        );
        return rows.some(
          (row) =>
            row !== null &&
            Number(row.id.split("-").at(-1)) < 120 &&
            row.bottom > 0 &&
            row.top < view.height,
        );
      })
      .toBe(true);
    expect(await archivedWindowRows.count()).toBeLessThanOrEqual(72);
    await page.screenshot({ path: testInfo.outputPath("threads-scroll.png") });
    await scroller.evaluate((element, top) => {
      element.scrollTop = top;
    }, previousTop);
    await threads.click();
    await setShowWorkers(page, true);
    const releaseWorkers = page.getByRole("button", {
      name: "2 archived workers",
      exact: true,
    });
    expect((await boxOf(threads)).y).toBeLessThan(
      (await boxOf(releaseWorkers)).y,
    );

    for (const [label, id, screenshot] of [
      ["1 archived worker", "wp-old-glossary", "one-worker.png"],
      ["2 archived workers", "wp-old-notes", "two-workers.png"],
    ] as const) {
      const group = page
        .getByRole("button", { name: label, exact: true })
        .first();
      await expect(workerRowOf(page, id)).toHaveCount(0);
      await group.click();
      await expect(workerRowOf(page, id)).toHaveCount(1);
      await workerRowOf(page, id).scrollIntoViewIfNeeded();
      await park(page);
      await page.screenshot({ path: testInfo.outputPath(screenshot) });
      await group.click();
    }

    const bots = page.getByRole("button", { name: "Archived 1", exact: true });
    await bots.click();
    const triage = page.getByRole("button", {
      name: "Triage helper",
      exact: true,
    });
    await expect(triage).toHaveCount(1);
    await triage.evaluate((element) =>
      element.scrollIntoView({ block: "center" }),
    );
    await expect(triage).toBeInViewport({ ratio: 1 });
    await expect(page.getByText("1 thread", { exact: true })).toBeVisible();
    const triageThreads = page.getByRole("button", {
      name: "1 archived thread",
      exact: true,
    });
    const triageWorkers = page.locator(
      '[data-row-key="archive-window:workers:wp-triage-bot:disclosure"]',
    );
    expect((await boxOf(triageThreads)).y).toBeLessThan(
      (await boxOf(triageWorkers)).y,
    );
    await park(page);
    await page.screenshot({ path: testInfo.outputPath("archived-bots.png") });
  });
}

/** No worker of the task is drawn anywhere in the Bots panel. */
async function expectNoWorkerRow(page: Page): Promise<void> {
  await expect(page.getByTestId("task-panel-worker-row")).toHaveCount(0);
  for (const id of WORKERS) {
    await expect(rowOf(page, id), id).toHaveCount(0);
  }
  // A failed worker marks its bot's row, never a row of its own.
  await expect(
    page
      .getByTestId("bot-failed-ping")
      .and(page.locator(':not([data-testid="task-panel-bot-row"] *)')),
  ).toHaveCount(0);
  await expect(page.getByText("Without a bot")).toHaveCount(0);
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

    test("lists the bots and the thread, and no worker row, with a failed worker in the task", async ({
      page,
    }, testInfo) => {
      await open(page, form.query);
      await park(page);

      await expect(rowOf(page, RELEASE_BOT)).toBeVisible();
      await expect(rowOf(page, DOCS_BOT)).toBeVisible();
      await expect(
        page
          .getByTestId("task-panel-thread-row")
          .filter({ hasText: "Rollout timing question" })
          .getByTestId("thread-mark"),
      ).toBeVisible();
      await expectNoWorkerRow(page);
      // The failed worker's bot marks one Failed ping; the other bot has none.
      const label = '[data-testid="bot-failed-ping"]';
      await expect(
        rowOf(page, DOCS_BOT).getByTestId("bot-state-marks").locator(label),
      ).toHaveCount(1);
      await expect(
        rowOf(page, RELEASE_BOT).getByTestId("bot-state-marks").locator(label),
      ).toHaveCount(0);
      await expect(page.getByTestId("task-panel-archived-bot-row")).toHaveCount(
        0,
      );
      await page.screenshot({
        path: testInfo.outputPath("a-show-archived-off.png"),
      });
    });

    test("opens a filter menu whose ticks are the waiting status, Show workers and Show archived, inside the screen", async ({
      page,
    }, testInfo) => {
      await open(page, form.query);
      await page.getByTestId("task-panel-bots-filter").first().click();

      const menu = page.getByRole("menu");
      await expect(menu).toBeVisible();
      await expect(page.getByRole("menuitemcheckbox")).toHaveText([
        "Failed · 1",
        "Show workers",
        "Show archived",
      ]);
      const box = await boxOf(menu);
      expect(box.x).toBeGreaterThanOrEqual(0);
      expect(box.x + box.width).toBeLessThanOrEqual(form.width + 0.5);
      await page.screenshot({
        path: testInfo.outputPath("b-filter-menu-open.png"),
      });
    });

    test("counts Show archived in the filter's badge once it is on", async ({
      page,
    }) => {
      await open(page, form.query);
      const filter = page.getByTestId("task-panel-bots-filter").first();
      await expect(filter).toHaveText("");

      await page.getByTestId("task-panel-bots-filter").first().click();
      await page
        .getByRole("menuitemcheckbox", { name: "Show archived" })
        .click();

      await expect(filter).toHaveText("1");
      await expect(page.getByTestId("task-panel-archived-bot-row")).toHaveCount(
        1,
      );
    });

    test("keeps bot rows apart with Show archived on, and draws no worker", async ({
      page,
    }) => {
      await open(page, form.query);
      await setArchive(page, "all");

      const rows = await page
        .locator(
          '[data-testid="task-panel-bots"] [data-testid="task-panel-bot-row"], [data-testid="task-panel-bots"] [data-testid="task-panel-archived-bot-row"]',
        )
        .evaluateAll((elements) =>
          elements.map((element) => {
            const rect = element.getBoundingClientRect();
            return { top: rect.top, bottom: rect.bottom };
          }),
        );
      expect(rows.length).toBe(3);
      for (let index = 1; index < rows.length; index += 1) {
        expect(rows[index].top).toBeGreaterThanOrEqual(
          rows[index - 1].bottom - 0.5,
        );
      }
      await expectNoWorkerRow(page);
    });

    test("reads a stored Archived only as Show archived on", async ({
      page,
    }) => {
      await open(page, form.query);
      await setArchive(page, "archived");

      await expect(page.getByTestId("task-panel-archived-bot-row")).toHaveCount(
        1,
      );
      await expect(rowOf(page, RELEASE_BOT)).toBeVisible();
      await expectNoWorkerRow(page);
      await page.getByTestId("task-panel-bots-filter").first().click();
      await expect(
        page.getByRole("menuitemcheckbox", { name: "Show archived" }),
      ).toBeChecked();
    });

    test("shows workers under their own bot and thread, and arrows do not hide threads or open chats", async ({
      page,
    }) => {
      await open(page, form.query);
      await setShowWorkers(page, true);

      await expect(workerRowOf(page, "wp-reviewer")).toBeVisible();
      await expect(workerRowOf(page, "wp-migration")).toBeVisible();
      await expect(workerRowOf(page, "wp-deps")).toBeVisible();
      await expect(rowOf(page, "wp-thread")).toBeVisible();
      await expect(workerRowOf(page, "wp-rehearsal")).toHaveCount(0);

      await page
        .getByRole("button", {
          name: "Show workers of Rollout timing question",
        })
        .click();
      await expect(workerRowOf(page, "wp-rehearsal")).toBeVisible();

      await page
        .getByRole("button", { name: "Hide workers of Release helper" })
        .click();
      await expect(workerRowOf(page, "wp-reviewer")).toHaveCount(0);
      await expect(rowOf(page, "wp-thread")).toBeVisible();
      expect(
        await page.evaluate(
          () => window.__botsPanelProbe?.openedChatIds() ?? [],
        ),
      ).toEqual([]);
    });

    test("scrolls to the Archived group's last row", async ({
      page,
    }, testInfo) => {
      await open(page, form.query);
      await setArchive(page, "all");
      const listBox = await boxOf(scrollerOf(page));
      await page.mouse.move(
        listBox.x + listBox.width / 2,
        listBox.y + listBox.height / 2,
      );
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

      const archivedRow = page.getByTestId("task-panel-archived-bot-row");
      await expect(archivedRow).toHaveAttribute("data-chat-id", TRIAGE_BOT);
      const scroller = await boxOf(scrollerOf(page));
      const archivedBox = await boxOf(archivedRow);
      expect(archivedBox.y + archivedBox.height).toBeLessThanOrEqual(
        scroller.y + scroller.height + 0.5,
      );
      const more = page.getByTestId(`epic-sidebar-more-${TRIAGE_BOT}`);
      await archivedRow.hover();
      await expect(more).toHaveCSS("opacity", "1");
      await more.click();
      await expect(page.getByRole("menuitem")).toHaveText(["Unarchive"]);
      await page.keyboard.press("Escape");
      await park(page);
      await page.screenshot({
        path: testInfo.outputPath("c-show-archived-on.png"),
      });
    });
  });
}

test("a bot with 51 workers starts closed, pages 50 plus one, and resets its page on close", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await open(page, "?many=51");
  await setShowWorkers(page, true);

  await expect(workerRowOf(page, "wp-many-worker-00")).toHaveCount(0);
  await page
    .getByRole("button", { name: "Show workers of Many workers" })
    .click();
  await expect(workerRowOf(page, "wp-many-worker-50")).toBeVisible();
  const scroller = scrollerOf(page);
  await scroller.evaluate((element) => {
    element.scrollTop = element.scrollHeight;
  });
  await expect(workerRowOf(page, "wp-many-worker-01")).toBeVisible();
  const more = page.getByRole("button", { name: "Show 1 more" });
  await expect(more).toBeVisible();
  await more.click();
  await expect(workerRowOf(page, "wp-many-worker-00")).toBeVisible();
  await scroller.evaluate((element) => {
    element.scrollTop = element.scrollHeight;
  });
  await expect(page.getByRole("button", { name: "Show 1 more" })).toHaveCount(
    0,
  );

  await scroller.evaluate((element) => {
    element.scrollTop = 0;
  });
  const hide = page.getByRole("button", {
    name: "Hide workers of Many workers",
  });
  await expect(hide).toBeVisible();
  await hide.click();
  await expect(workerRowOf(page, "wp-many-worker-00")).toHaveCount(0);
  await page
    .getByRole("button", { name: "Show workers of Many workers" })
    .click();
  await expect(workerRowOf(page, "wp-many-worker-50")).toBeVisible();
  await scroller.evaluate((element) => {
    element.scrollTop = element.scrollHeight;
  });
  await expect(workerRowOf(page, "wp-many-worker-01")).toBeVisible();
  await expect(page.getByRole("button", { name: "Show 1 more" })).toBeVisible();
});

test("Show workers and Show archived keep the phone Filter menu and its trigger mounted", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await open(page, "?drawer=1");
  const filter = page.getByTestId("task-panel-bots-filter").first();
  await filter.click();
  const trigger = await filter.evaluateHandle((element) => element);
  const workers = page.getByRole("menuitemcheckbox", { name: "Show workers" });
  for (const checked of ["true", "false"]) {
    await workers.click();
    await expect(workers).toHaveAttribute("aria-checked", checked);
  }
  const archived = page.getByRole("menuitemcheckbox", {
    name: "Show archived",
  });
  await archived.click();
  await expect(archived).toHaveAttribute("aria-checked", "true");
  await dismissFilter(page, filter);
  expect(
    await trigger.evaluate((element) => document.activeElement === element),
  ).toBe(true);
  await trigger.dispose();
});

test("clearing an offscreen focused worker path preserves the scrolled anchor", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 360 });
  await open(page, "?archivedPath=1");
  await setShowWorkers(page, true);
  await page.evaluate(() => window.__botsPanelProbe?.failed(["wp-links"]));
  const arrow = page.getByRole("button", {
    name: "Show workers of Release reviewer",
  });
  await arrow.focus();
  const anchor = workerRowOf(page, "wp-anchor-filler-3");
  await anchor.evaluate((element) =>
    element.scrollIntoView({ block: "start" }),
  );
  await expect(anchor).toBeInViewport();
  await expect(arrow).not.toBeInViewport();
  const deps = workerRowOf(page, "wp-deps");
  await expect(deps).not.toBeInViewport();
  expect(
    await arrow.evaluate((element) => element === document.activeElement),
  ).toBe(true);
  const before = await boxOf(anchor);
  await page.evaluate(() => window.__botsPanelProbe?.failed([]));
  await expect(arrow).toHaveCount(0);
  await expect(deps).toBeFocused();
  expect((await boxOf(anchor)).y).toBeCloseTo(before.y, 0);
});

for (const pending of [false, true]) {
  test(`focus returns to Bots search when the last kept archived root leaves with discovery ${pending ? "pending" : "complete"}`, async ({
    page,
  }) => {
    await open(page, `?lastRootFocus=1&pendingDiscovery=${Number(pending)}`);
    await setShowWorkers(page, true);

    const archivedBot = page.getByTestId("task-panel-archived-bot-row");
    await expect(archivedBot).toHaveCount(0);
    await page.evaluate(() => window.__botsPanelProbe?.failed(["wp-triage-b"]));
    await expect(archivedBot).toBeVisible();
    await expect(archivedBot).toHaveAttribute("data-chat-id", TRIAGE_BOT);
    const archivedWorker = workerRowOf(page, "wp-triage-a");
    await expect(archivedWorker).toBeVisible();
    const workerArrow = page.getByRole("button", {
      name: "Show workers of Issue labeler",
    });
    await expect(workerArrow).toBeVisible();
    await workerArrow.click();

    const lastWorker = workerRowOf(page, "wp-triage-b");
    await expect(lastWorker).toBeVisible();
    await lastWorker.focus();
    await expect(lastWorker).toBeFocused();
    await page.evaluate(() => window.__botsPanelProbe?.failed([]));
    await expect(archivedBot).toHaveCount(0);
    await expect(page.getByTestId("task-panel-bot-row")).toHaveCount(0);
    await expect(page.getByTestId("task-panel-worker-row")).toHaveCount(0);
    await expect(page.getByTestId("task-panel-thread-row")).toHaveCount(0);
    expect(
      await page
        .getByTestId("task-panel-bots-search-bar")
        .locator("input")
        .evaluate((element) => element === document.activeElement),
    ).toBe(true);
    if (pending)
      await expect(page.getByText("Loading", { exact: true })).toBeVisible();
  });
}

test("a failed worker path entering and leaving above a visible anchor preserves its position", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 360 });
  await open(page, "?archivedPath=1");
  await setShowWorkers(page, true);

  const anchor = workerRowOf(page, "wp-migration");
  await anchor.scrollIntoViewIfNeeded();
  const scroller = scrollerOf(page);
  const offset = (await boxOf(anchor)).y - (await boxOf(scroller)).y - 8;
  await scroller.evaluate(async (element, delta) => {
    if (Math.round(delta) === 0) return;
    const end = new Promise<void>((resolve) =>
      element.addEventListener("scrollend", () => resolve(), { once: true }),
    );
    element.scrollTop += delta;
    await end;
  }, offset);
  const before = await boxOf(anchor);
  const scrollRange = await scroller.evaluate((element) => ({
    scrollHeight: element.scrollHeight,
    clientHeight: element.clientHeight,
    top: element.getBoundingClientRect().top,
  }));
  expect(scrollRange.scrollHeight).toBeGreaterThan(scrollRange.clientHeight);
  expect(before.y).toBeCloseTo(scrollRange.top + 8, 0);

  const changeFailure = (failed: string[]) =>
    scroller.evaluate(async (element, ids) => {
      const restored = new Promise<void>((resolve) =>
        element.addEventListener("scrollend", () => resolve(), { once: true }),
      );
      window.__botsPanelProbe?.failed(ids);
      await restored;
    }, failed);
  await expect(workerRowOf(page, "wp-reviewer")).toHaveCount(0);
  await changeFailure(["wp-links"]);
  await expect(workerRowOf(page, "wp-reviewer")).toBeVisible();
  await expect(workerRowOf(page, "wp-changelog")).toHaveCount(0);
  expect((await boxOf(anchor)).y).toBeCloseTo(before.y, 0);

  await changeFailure([]);
  await expect(workerRowOf(page, "wp-reviewer")).toHaveCount(0);
  expect((await boxOf(anchor)).y).toBeCloseTo(before.y, 0);
});

test("focus moves to the next surviving worker when its focused archived path leaves", async ({
  page,
}) => {
  await open(page, "?archivedPath=1");
  await setShowWorkers(page, true);
  await expect(workerRowOf(page, "wp-reviewer")).toHaveCount(0);
  await page.evaluate(() => window.__botsPanelProbe?.failed(["wp-links"]));
  const reviewerArrow = page.getByRole("button", {
    name: "Show workers of Release reviewer",
  });
  await expect(reviewerArrow).toBeVisible();
  await reviewerArrow.focus();
  await expect(reviewerArrow).toBeFocused();

  await page.evaluate(() => window.__botsPanelProbe?.failed([]));
  await expect(workerRowOf(page, "wp-reviewer")).toHaveCount(0);
  await expect(workerRowOf(page, "wp-deps")).toBeFocused();
});

test("losing a live bot's only worker arrow restores focus to its same-row control", async ({
  page,
}) => {
  await open(page, "?archivedPath=1&liveParent=1");
  await setShowWorkers(page, true);
  await expect(workerRowOf(page, "wp-reviewer")).toHaveCount(0);
  await page.evaluate(() => window.__botsPanelProbe?.failed(["wp-links"]));
  const botArrow = page.getByRole("button", {
    name: /^(Show|Hide) workers of Release helper$/,
  });
  await expect(botArrow).toBeVisible();
  await botArrow.focus();
  await expect(botArrow).toBeFocused();
  await page.evaluate(() => window.__botsPanelProbe?.failed([]));
  await expect(workerRowOf(page, "wp-reviewer")).toHaveCount(0);
  await expect(
    page.getByRole("button", {
      name: /^(Show|Hide) workers of Release helper$/,
    }),
  ).toHaveCount(0);
  await expect(
    rowOf(page, RELEASE_BOT).getByRole("button").first(),
  ).toBeFocused();
});

test("Show more focuses the displaced worker and keeps focus through demotion at the second page", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await open(page, "?many=101&promotion=1");
  await setShowWorkers(page, true);
  await page
    .getByRole("button", { name: "Show workers of Many workers" })
    .click();

  await expect(workerRowOf(page, "wp-many-worker-00")).toHaveCount(0);
  const scroller = scrollerOf(page);
  await scroller.evaluate((element) => {
    element.scrollTop = element.scrollHeight;
  });
  const more = page.getByRole("button", { name: "Show 50 more" });
  await more.scrollIntoViewIfNeeded();
  const displaced = workerRowOf(page, "wp-many-worker-51");
  await expect(displaced).toBeVisible();
  await expect(displaced).toBeInViewport();
  await page.evaluate(() =>
    window.__botsPanelProbe?.failed(["wp-many-worker-00-child"]),
  );
  await scroller.evaluate((element) => {
    element.scrollTop = 0;
  });
  const promoted = workerRowOf(page, "wp-many-worker-00");
  await expect(promoted).toBeVisible();
  await promoted.scrollIntoViewIfNeeded();
  await expect(displaced).toHaveCount(0);

  await scroller.evaluate((element) => {
    element.scrollTop = element.scrollHeight;
  });
  await expect(more).toBeVisible();
  await expect(displaced).toHaveCount(0);
  await more.focus();
  await page.keyboard.press("Enter");
  await expect(displaced).toBeVisible();
  await expect(displaced).toBeFocused();
  const remaining = page.getByRole("button", { name: "Show 1 more" });
  await scroller.evaluate((element) => {
    element.scrollTop = element.scrollHeight;
  });
  await expect(remaining).toBeInViewport();
  const last = workerRowOf(page, "wp-many-worker-01");
  await expect(last).toHaveCount(0);
  await page.evaluate(() => window.__botsPanelProbe?.failed([]));
  await expect(last).toBeInViewport();
  expect(
    await displaced.evaluate((element) => document.activeElement === element),
  ).toBe(true);
  await remaining.focus();
  await page.keyboard.press("Enter");
  await expect(promoted).toBeFocused();
  await expect(promoted).toBeInViewport();
  await expect(remaining).toHaveCount(0);
});

test("keyboard Show 50 more focuses the first added worker", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await open(page, "?many=101");
  await setShowWorkers(page, true);
  await page
    .getByRole("button", { name: "Show workers of Many workers" })
    .click();

  const more = page.getByRole("button", { name: "Show 50 more" });
  await expect(more).toBeVisible();
  await more.scrollIntoViewIfNeeded();
  await more.focus();
  await page.keyboard.press("Enter");

  const added = workerRowOf(page, "wp-many-worker-50");
  await expect(added).toBeVisible();
  await expect(added).toBeInViewport();
  await expect(added).toBeFocused();
  await expect(added).toHaveAccessibleName("Many worker 50");
  await expect(page.getByRole("button", { name: "Show 1 more" })).toBeVisible();
});

test("a pointer click on Show 50 more focuses the first added worker", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await open(page, "?many=101");
  await setShowWorkers(page, true);
  await page
    .getByRole("button", { name: "Show workers of Many workers" })
    .click();

  const more = page.getByRole("button", { name: "Show 50 more" });
  await expect(more).toBeVisible();
  await more.scrollIntoViewIfNeeded();
  await more.click();

  const added = workerRowOf(page, "wp-many-worker-50");
  await expect(added).toBeVisible();
  await expect(added).toBeInViewport();
  await expect(added).toBeFocused();
  await expect(added).toHaveAccessibleName("Many worker 50");
  const disclosure = page.getByRole("button", {
    name: "Show workers of Many worker 50",
  });
  await expect(disclosure).toBeVisible();
  await page.keyboard.press("Tab");
  await expect(disclosure).toBeFocused();
});

test("Enter focuses the newly added worker's disclosure when its open control is disabled", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await open(page, "?many=101&lockedworker=1");
  await setShowWorkers(page, true);
  await page
    .getByRole("button", { name: "Show workers of Many workers" })
    .click();

  const more = page.getByRole("button", { name: "Show 50 more" });
  await more.scrollIntoViewIfNeeded();
  await more.focus();
  await page.keyboard.press("Enter");

  const inertWorker = workerRowOf(page, "wp-many-worker-50");
  const arrow = page.getByRole("button", {
    name: "Show workers of Many worker 50",
  });
  const followingWorker = workerRowOf(page, "wp-many-worker-49");
  const previousWorker = workerRowOf(page, "wp-many-worker-51");
  await expect(inertWorker).toBeDisabled();
  await expect(arrow).toBeFocused();

  await page.keyboard.press("Tab");
  await expect(workerMoreOf(page, "Many worker 50")).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(followingWorker).toBeFocused();
  await page.keyboard.press("Shift+Tab");
  await expect(workerMoreOf(page, "Many worker 50")).toBeFocused();
  await page.keyboard.press("Shift+Tab");
  await expect(arrow).toBeFocused();
  await page.keyboard.press("Shift+Tab");
  await expect(workerMoreOf(page, "Many worker 51")).toBeFocused();
  await page.keyboard.press("Shift+Tab");
  await expect(previousWorker).toBeFocused();
});

test("Tab and Shift+Tab cross the virtual boundary through an arrow-only worker", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 390 });
  await open(page, "?many=101&boundary=1");
  await setShowWorkers(page, true);
  await page
    .getByRole("button", { name: "Show workers of Many workers" })
    .click();

  const enabled = workerRowOf(page, "wp-many-worker-100");
  const arrowOnly = workerRowOf(page, "wp-many-worker-51");
  const arrow = page.getByRole("button", {
    name: "Show workers of Many worker 51",
  });
  await expect(enabled).toBeVisible();
  await expect(enabled).toBeEnabled();
  await expect(arrowOnly).toHaveCount(0);
  await enabled.focus();
  await page.keyboard.press("Tab");
  await expect(workerMoreOf(page, "Many worker 100")).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(arrowOnly).toBeVisible();
  await expect(arrowOnly).toBeDisabled();
  await expect(arrow).toBeFocused();
  const more = page.getByRole("button", { name: "Show 50 more" });
  await more.focus();
  await expect(more).toBeFocused();
  await more.press("Enter");
  await nextFrames(page, 2);
  await expect(enabled).toHaveCount(0);
  await page.keyboard.press("Shift+Tab");
  await expect(arrow).toBeFocused();
  await page.keyboard.press("Shift+Tab");
  await expect(workerMoreOf(page, "Many worker 100")).toBeFocused();
  await page.keyboard.press("Shift+Tab");
  await expect(enabled).toBeVisible();
  await expect(enabled).toBeFocused();
});

test("Show more skips an inert first worker for the next enabled row", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await open(page, "?many=101&lockedworker=first");
  await setShowWorkers(page, true);
  await page
    .getByRole("button", { name: "Show workers of Many workers" })
    .click();
  const more = page.getByRole("button", { name: "Show 50 more" });
  await more.scrollIntoViewIfNeeded();
  await more.focus();
  await page.keyboard.press("Enter");

  await expect(workerRowOf(page, "wp-many-worker-50")).toBeDisabled();
  await expect(workerRowOf(page, "wp-many-worker-49")).toBeFocused();
});

test("all-inert added pages keep Show more focused until the last page falls back", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await open(page, "?many=101&lockedworker=all");
  await setShowWorkers(page, true);
  await page
    .getByRole("button", { name: "Show workers of Many workers" })
    .click();
  const scroller = scrollerOf(page);
  const more = page.getByRole("button", { name: "Show 50 more" });
  await more.scrollIntoViewIfNeeded();
  await more.focus();
  const drawn = await scroller.evaluateHandle((element) => {
    const keys: string[] = [];
    new MutationObserver((records) => {
      for (const { addedNodes } of records)
        for (const node of addedNodes)
          if (node instanceof HTMLElement && node.dataset.rowKey !== undefined)
            keys.push(node.dataset.rowKey);
    }).observe(element, { childList: true, subtree: true });
    return keys;
  });
  await page.keyboard.press("Enter");

  const nextPage = page.getByRole("button", { name: "Show 1 more" });
  await expect(nextPage).toBeFocused();
  // Rows the press may not focus are passed over undrawn, between the window
  // it was made in and the one its button is in.
  const drawnKeys = await drawn.evaluate((keys) => keys);
  expect(drawnKeys).toContain("worker:wp-many-worker-50");
  expect(drawnKeys).not.toContain("worker:wp-many-worker-38");
  await page.keyboard.press("Enter");
  await expect(
    page.getByRole("button", { name: "Hide workers of Many workers" }),
  ).toBeFocused();
  await expect(nextPage).toHaveCount(0);
  await scroller.evaluate((element) => {
    element.scrollTop = element.scrollHeight;
  });
  await expect(workerRowOf(page, "wp-many-worker-00")).toBeDisabled();
  await expect(page.getByRole("button", { name: /Show \d+ more/ })).toHaveCount(
    0,
  );
});

test("opening a worker arrow reveals its offscreen child without opening a chat", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await open(page, "?many=101");
  await setShowWorkers(page, true);
  await page
    .getByRole("button", { name: "Show workers of Many workers" })
    .click();
  const more = page.getByRole("button", { name: "Show 50 more" });
  await more.scrollIntoViewIfNeeded();
  await more.click();

  const parent = workerRowOf(page, "wp-many-worker-50");
  const scroller = scrollerOf(page);
  await expect(workerRowOf(page, "wp-many-worker-child")).toHaveCount(0);
  const parentBox = await parent.boundingBox();
  const scrollerBox = await scroller.boundingBox();
  if (parentBox === null || scrollerBox === null) {
    throw new Error("first added worker or Bots scroller has no layout");
  }
  await parent.scrollIntoViewIfNeeded();
  const parentContentTop = await parent.evaluate((element) => {
    const list = element.closest<HTMLElement>(
      "[data-testid='task-panel-bots']",
    );
    const scrollport = list?.closest<HTMLElement>(".overflow-y-auto");
    if (scrollport === null || scrollport === undefined) {
      throw new Error("Bots list has no scrollport");
    }
    return (
      element.getBoundingClientRect().top -
      scrollport.getBoundingClientRect().top +
      scrollport.scrollTop
    );
  });
  await scroller.evaluate((element, top) => {
    const parent = document.querySelector<HTMLElement>(
      '[data-testid="task-panel-worker-row"][data-chat-id="wp-many-worker-50"]',
    );
    if (parent === null) throw new Error("the first added worker is missing");
    element.scrollTop = top - element.clientHeight + parent.offsetHeight;
  }, parentContentTop);
  await expect(parent).toBeInViewport();
  const parentAtBottom = await parent.boundingBox();
  const parentScrollport = await scroller.boundingBox();
  if (parentAtBottom === null || parentScrollport === null) {
    throw new Error("the positioned worker or Bots scroller has no layout");
  }
  expect(parentAtBottom.y + parentAtBottom.height).toBeCloseTo(
    parentScrollport.y + parentScrollport.height,
    0,
  );
  const visibleRoomBelowParent =
    parentScrollport.y +
    parentScrollport.height -
    (parentAtBottom.y + parentAtBottom.height);
  expect(visibleRoomBelowParent).toBeLessThan(parentAtBottom.height);
  const openedBefore = await page.evaluate(() =>
    window.__botsPanelProbe?.openedChatIds(),
  );
  await page
    .getByRole("button", { name: "Show workers of Many worker 50" })
    .click();
  const child = workerRowOf(page, "wp-many-worker-child");
  await expect(child).toBeInViewport({ ratio: 1 });
  const beforeClose = await scroller.evaluate((element) => element.scrollTop);
  await page
    .getByRole("button", { name: "Hide workers of Many worker 50" })
    .click();
  await expect(child).toHaveCount(0);
  await nextFrames(page, 2);
  expect(await scroller.evaluate((element) => element.scrollTop)).toBe(
    beforeClose,
  );
  expect(
    await page.evaluate(() => window.__botsPanelProbe?.openedChatIds()),
  ).toEqual(openedBefore);
  await expect(page.getByRole("menu")).toHaveCount(0);
  await expect(page.getByTestId("drag-overlay-marker")).toHaveCount(0);
});

test("opening the worker list after the crowded thread block reveals its first worker", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await open(page, "?threadcrowd=1");
  await setShowWorkers(page, true);
  const botOpen = page.getByRole("button", {
    name: "Show workers of Release helper",
  });
  const botClose = page.getByRole("button", {
    name: "Hide workers of Release helper",
  });
  await expect(botClose).toBeVisible();
  const firstWorker = workerRowOf(page, "wp-deps");
  await expect(firstWorker).toHaveCount(0);
  await botClose.click();
  await expect(firstWorker).toHaveCount(0);
  const menusBefore = await page.evaluate(() =>
    window.__botsPanelProbe?.menuStarts(),
  );
  const openedBefore = await page.evaluate(() =>
    window.__botsPanelProbe?.openedChatIds(),
  );
  await botOpen.click();
  await nextFrames(page, 2);
  await expect(firstWorker).toBeInViewport();
  const scroller = scrollerOf(page);
  await scroller.evaluate((element) => {
    element.scrollTop = 0;
  });
  await nextFrames(page, 2);
  await expect(botClose).toBeVisible();
  const beforeClose = await scroller.evaluate((element) => element.scrollTop);
  await botClose.click();
  await expect(firstWorker).toHaveCount(0);
  await nextFrames(page, 2);
  expect(await scroller.evaluate((element) => element.scrollTop)).toBe(
    beforeClose,
  );
  expect(await page.evaluate(() => window.__botsPanelProbe?.menuStarts())).toBe(
    menusBefore,
  );
  expect(
    await page.evaluate(() => window.__botsPanelProbe?.openedChatIds()),
  ).toEqual(openedBefore);
});

test("short and long worker arrows open only their nested rows", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await open(page, "");
  await setShowWorkers(page, true);
  const openedBefore = await page.evaluate(() =>
    window.__botsPanelProbe?.openedChatIds(),
  );

  await page
    .getByRole("button", { name: "Show workers of Release reviewer" })
    .click();
  await expect(workerRowOf(page, "wp-changelog")).toBeVisible();
  await page
    .getByRole("button", { name: "Show workers of Changelog checker" })
    .click();
  const links = workerRowOf(page, "wp-links");
  await expect(links).toBeVisible();
  await page
    .getByRole("button", {
      name: "Show workers of Link validator for every page the release notes mention",
    })
    .click();
  await expect(workerRowOf(page, "wp-anchor-check")).toBeVisible();

  expect(
    await page.evaluate(() => window.__botsPanelProbe?.openedChatIds()),
  ).toEqual(openedBefore);
  await expect(page.getByRole("menu")).toHaveCount(0);
  await expect(page.getByTestId("drag-overlay-marker")).toHaveCount(0);
});

test("locked and archived worker arrows reveal children without opening or dragging", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await open(page, "?lockedworker=1");
  await setShowWorkers(page, true);
  await setArchive(page, "all");
  const openedBefore = await page.evaluate(() =>
    window.__botsPanelProbe?.openedChatIds(),
  );

  const locked = workerRowOf(page, "wp-reviewer");
  await expect(locked).toBeDisabled();
  await page
    .getByRole("button", { name: "Show workers of Release reviewer" })
    .click();
  await expect(workerRowOf(page, "wp-changelog")).toBeVisible();
  await page
    .getByRole("button", { name: "Show workers of Issue labeler" })
    .click();
  await expect(workerRowOf(page, "wp-triage-b")).toBeVisible();

  expect(
    await page.evaluate(() => window.__botsPanelProbe?.openedChatIds()),
  ).toEqual(openedBefore);
  await expect(page.getByRole("menu")).toHaveCount(0);
  await expect(page.getByTestId("drag-overlay-marker")).toHaveCount(0);
});

test("a worker name starts a real drag with the worker marker", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await open(page, "?depth=1");
  await setShowWorkers(page, true);
  const worker = workerRowOf(page, "wp-reviewer");
  const box = await worker.boundingBox();
  if (box === null) throw new Error("worker row has no layout");

  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(
    box.x + box.width / 2 + 28,
    box.y + box.height / 2 + 12,
    {
      steps: 4,
    },
  );
  await expect(page.getByTestId("drag-overlay-marker")).toBeVisible();
  await page.mouse.up();
  await expect(page.getByTestId("drag-overlay-marker")).toHaveCount(0);
});

test.describe("a reveal in the phone drawer, 390", () => {
  test.use({ viewport: { width: 390, height: 844 }, colorScheme: "dark" });

  test("highlights the bot in Bots on the first try, from the Artifacts panel", async ({
    page,
  }) => {
    await open(page, "?drawer=1");
    await page.getByRole("tab", { name: /Artifacts/ }).click();
    await expect(page.getByTestId("task-panel-view-artifacts")).toBeVisible();

    await page.evaluate(() => window.__botsPanelProbe?.reveal("wp-docs-bot"));

    const target = page
      .getByTestId("task-panel-view-bots")
      .locator(`[data-sidebar-node-id="${"wp-docs-bot"}"]`);
    await expect(target).toHaveAttribute(
      "data-sidebar-reveal-highlighted",
      "true",
    );
    const geometry = await target.evaluate((row) => {
      const region = row.closest<HTMLElement>(
        '[data-testid="task-panel-bots"]',
      );
      const scroller = region?.parentElement;
      const search = scroller?.querySelector<HTMLElement>(
        '[data-testid="task-panel-bots-search-bar"]',
      );
      const title = row.querySelector<HTMLButtonElement>("button");
      if (
        region === null ||
        scroller === null ||
        scroller === undefined ||
        search === null ||
        search === undefined ||
        title === null
      )
        throw new Error(
          "the drawer's Bots scroller, search or title is missing",
        );
      const port = scroller.getBoundingClientRect();
      const box = title.getBoundingClientRect();
      const x = (box.left + box.right) / 2;
      const y = (box.top + box.bottom) / 2;
      const hit = document.elementFromPoint(x, y);
      return {
        overflow: getComputedStyle(scroller).overflowY,
        y,
        top: Math.max(
          port.top + scroller.clientTop,
          search.getBoundingClientRect().bottom,
        ),
        bottom: port.top + scroller.clientTop + scroller.clientHeight,
        hit: hit !== null && title.contains(hit),
      };
    });
    expect(["auto", "scroll"]).toContain(geometry.overflow);
    expect(geometry.y).toBeGreaterThan(geometry.top);
    expect(geometry.y).toBeLessThan(geometry.bottom);
    expect(geometry.hit).toBe(true);
  });
});

// These cases use the large-list fixture, while exercising the same Bots panel.
test.describe("windowed Bots reveals", () => {
  test.use({ viewport: { width: 420, height: 560 }, deviceScaleFactor: 1 });
  async function revealLiveBot(page: Page, chatId: string): Promise<void> {
    await page.evaluate((id) => {
      if (window.__botsResizeReveal === undefined)
        throw new Error("the real reveal producer is not ready");
      window.__botsResizeReveal(id);
    }, chatId);
  }

  async function expectRevealHit(row: Locator, port: Locator): Promise<void> {
    await expect(row).toHaveAttribute(
      "data-sidebar-reveal-highlighted",
      "true",
    );
    const sample = await row.evaluate((element) => {
      const scroller = element.closest<HTMLElement>(
        '[data-testid="task-panel-bots-scrollport"]',
      );
      const search = scroller?.querySelector<HTMLElement>(
        '[data-testid="task-panel-bots-search-bar"]',
      );
      if (scroller === null || search === null || search === undefined)
        throw new Error("the Bots scrollport or Search is missing");
      const title = element.querySelector<HTMLButtonElement>("button");
      if (title === null) throw new Error("the revealed bot title is missing");
      const rowBox = title.getBoundingClientRect();
      const portBox = scroller.getBoundingClientRect();
      const searchBox = search.getBoundingClientRect();
      const x = (rowBox.left + rowBox.right) / 2;
      const y = (rowBox.top + rowBox.bottom) / 2;
      const hit = document.elementFromPoint(x, y);
      return {
        y,
        top: Math.max(portBox.top + scroller.clientTop, searchBox.bottom),
        bottom: portBox.top + scroller.clientTop + scroller.clientHeight,
        hit: hit !== null && title.contains(hit),
      };
    });
    expect(sample.y).toBeGreaterThan(sample.top);
    expect(sample.y).toBeLessThan(sample.bottom);
    expect(sample.hit).toBe(true);
    await expect(port).toBeVisible();
  }

  test("an upward off-window Bots reveal lands below sticky Search", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1000, height: 800 });
    await page.goto(`${fixture("task-panel-bots-resize")}?live=1`);
    const port = page.getByTestId("task-panel-bots-scrollport");
    const targetId = "task-panel-resize-live-010";
    const target = port.locator(`[data-chat-id="${targetId}"]`);
    await expect(port.getByTestId("task-panel-bot-row").first()).toBeVisible();
    await port.evaluate((element) => {
      element.scrollTop = element.scrollHeight;
    });
    await nextFrames(page, 3);
    await expect(target).toHaveCount(0);
    await revealLiveBot(page, targetId);
    await expectRevealHit(target, port);
  });

  test("a queued flat Bots reveal survives a hidden font change", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1000, height: 800 });
    await page.goto(`${fixture("task-panel-bots-resize")}?live=1`);
    const port = page.getByTestId("task-panel-bots-scrollport");
    const targetId = "task-panel-resize-live-060";
    const target = port.locator(`[data-chat-id="${targetId}"]`);
    await expect(port.getByTestId("task-panel-bot-row").first()).toBeVisible();
    await expect(target).toHaveCount(0);
    const timer = await page.evaluateHandle(() => {
      const browser: Window = window;
      const setDescriptor = Object.getOwnPropertyDescriptor(
        browser,
        "setTimeout",
      );
      const clearDescriptor = Object.getOwnPropertyDescriptor(
        browser,
        "clearTimeout",
      );
      const nativeSet = browser.setTimeout.bind(browser);
      const nativeClear = browser.clearTimeout.bind(browser);
      const timers = new Map<
        number,
        { readonly due: number; readonly run: () => void }
      >();
      let now = 0;
      let nextId = -1;
      browser.setTimeout = (callback: TimerHandler, ...args: unknown[]) => {
        if (
          args[0] === 3_000 &&
          typeof callback === "function" &&
          args.length === 1
        ) {
          const id = nextId--;
          timers.set(id, {
            due: now + 3_000,
            run: () => {
              Reflect.apply(callback, browser, []);
            },
          });
          return id;
        }
        const result: unknown = Reflect.apply(nativeSet, browser, [
          callback,
          ...args,
        ]);
        if (typeof result !== "number") throw new Error("invalid timer id");
        return result;
      };
      browser.clearTimeout = (id) => {
        if (typeof id === "number" && timers.delete(id)) return;
        nativeClear.call(browser, id);
      };
      return {
        advance: (ms: number) => {
          now += ms;
          for (const [id, entry] of timers) {
            if (entry.due > now) continue;
            timers.delete(id);
            entry.run();
          }
        },
        restore: () => {
          if (setDescriptor === undefined)
            Reflect.deleteProperty(browser, "setTimeout");
          else Object.defineProperty(browser, "setTimeout", setDescriptor);
          if (clearDescriptor === undefined)
            Reflect.deleteProperty(browser, "clearTimeout");
          else Object.defineProperty(browser, "clearTimeout", clearDescriptor);
        },
      };
    });
    try {
      await page.evaluate(() => window.__botsResizeSuspense?.suspend());
      await expect(page.getByTestId("suspended-bots")).toBeVisible();
      await page.evaluate(() => {
        document.documentElement.style.fontSize = "24px";
      });
      await revealLiveBot(page, targetId);
      await page.evaluate(() => window.__botsResizeSuspense?.resume());
      await expect(page.getByTestId("suspended-bots")).toHaveCount(0);
      await expectRevealHit(target, port);
      await timer.evaluate((clock) => clock.advance(2_999));
      expect(await target.getAttribute("data-sidebar-reveal-highlighted")).toBe(
        "true",
      );
      await timer.evaluate((clock) => clock.advance(2));
      expect(
        await target.getAttribute("data-sidebar-reveal-highlighted"),
      ).toBeNull();
    } finally {
      await timer.evaluate((clock) => clock.restore());
      await timer.dispose();
    }
  });
});

test.describe("coarse pointer touch targets", () => {
  test.use({
    viewport: { width: 390, height: 844 },
    isMobile: true,
    hasTouch: true,
    colorScheme: "dark",
  });

  test("keeps each Bots filter option and thread row at least 44px tall at the app's default root font", async ({
    page,
  }) => {
    await open(page, "?drawer=1");
    await page.evaluate(() => {
      document.documentElement.style.fontSize = "15px";
    });
    await nextFrames(page, 2);

    expect(
      await page.evaluate(() => matchMedia("(pointer: coarse)").matches),
      "coarse pointer premise must hold",
    ).toBe(true);

    const threadBox = await boxOf(
      page.getByTestId("task-panel-thread-row").first(),
    );
    expect(threadBox.height).toBeGreaterThanOrEqual(44);

    await page.getByTestId("task-panel-bots-filter").first().click();
    const menu = page.getByRole("menu");
    await expect(menu).toBeVisible();
    await menu.evaluate((el) =>
      Promise.all(
        el
          .getAnimations({ subtree: true })
          .map((animation) => animation.finished),
      ),
    );

    for (const option of [
      page.getByRole("menuitemradio", { name: "My threads" }),
      page.getByRole("menuitemradio", { name: "All threads" }),
      page.getByRole("menuitemcheckbox", { name: "Show workers" }),
      page.getByRole("menuitemcheckbox", { name: "Show archived" }),
    ]) {
      const optionBox = await boxOf(option);
      expect(optionBox.height).toBeGreaterThanOrEqual(44);
    }

    const ordering = page.getByRole("menuitem", { name: /^Ordering/ });
    expect((await boxOf(ordering)).height).toBeGreaterThanOrEqual(44);
    await ordering.tap();
    await expect(page.getByRole("menuitem", { name: "Back" })).toBeVisible();
    for (const row of [
      page.getByRole("menuitem", { name: "Back" }),
      page.getByRole("menuitemradio", { name: "Custom" }),
      page.getByRole("menuitemradio", { name: "Last updated" }),
      page.getByRole("menuitemradio", { name: "Date created" }),
      page.getByRole("menuitemradio", { name: "Name" }),
      page.getByRole("menuitemradio", { name: "Descending" }),
      page.getByRole("menuitemradio", { name: "Ascending" }),
    ]) {
      expect((await boxOf(row)).height).toBeGreaterThanOrEqual(44);
    }
  });

  test("touching a set-aside worker and worker arrows opens neither chat nor drag", async ({
    page,
  }) => {
    await page.clock.install();
    await open(page, "?drawer=1&setaside=1");
    await setShowWorkers(page, true);
    const before = await touchOutcomes(page);
    const restricted = workerRowOf(page, "wp-reviewer");
    await expect(restricted).toBeDisabled();
    const arrow = page.getByRole("button", {
      name: "Show workers of Release reviewer",
    });
    await arrow.tap();
    await expect(workerRowOf(page, "wp-changelog")).toBeVisible();
    await holdAndMoveTouch(page, restricted);
    await nextFrames(page, 2);
    expect(await touchOutcomes(page)).toEqual(before);
    await expect(page.getByRole("menu")).toHaveCount(0);

    const changelogArrow = page.getByRole("button", {
      name: "Show workers of Changelog checker",
    });
    await changelogArrow.tap();
    await expect(workerRowOf(page, "wp-links")).toBeVisible();
    await nextFrames(page, 2);
    expect(await touchOutcomes(page)).toEqual(before);

    const longArrow = page.getByRole("button", {
      name: "Show workers of Link validator for every page the release notes mention",
    });
    await longArrow.tap();
    await expect(workerRowOf(page, "wp-anchor-check")).toBeVisible();
    await nextFrames(page, 2);
    expect(await touchOutcomes(page)).toEqual(before);
    const openLongArrow = page.getByRole("button", {
      name: "Hide workers of Link validator for every page the release notes mention",
    });
    await holdAndMoveTouch(page, openLongArrow);
    await nextFrames(page, 2);
    expect(await touchOutcomes(page)).toEqual(before);

    await setArchive(page, "all");
    const archivedBefore = await touchOutcomes(page);
    const archivedArrow = page.getByRole("button", {
      name: "Show workers of Issue labeler",
    });
    await expect(archivedArrow).toBeVisible();
    await archivedArrow.scrollIntoViewIfNeeded();
    await expect(archivedArrow).toBeInViewport();
    const archivedBox = await archivedArrow.boundingBox();
    if (archivedBox === null)
      throw new Error("archived worker arrow has no layout");
    const archivedHit = await page.evaluate(
      (point) =>
        document
          .elementFromPoint(point.x, point.y)
          ?.closest("button")
          ?.getAttribute("aria-label"),
      {
        x: archivedBox.x + archivedBox.width / 2,
        y: archivedBox.y + archivedBox.height / 2,
      },
    );
    expect(archivedHit).toBe("Show workers of Issue labeler");
    await page.touchscreen.tap(
      archivedBox.x + archivedBox.width / 2,
      archivedBox.y + archivedBox.height / 2,
    );
    await expect(workerRowOf(page, "wp-triage-b")).toBeVisible();
    await nextFrames(page, 2);
    expect(await touchOutcomes(page)).toEqual(archivedBefore);
  });

  test("keeps a worker row, its arrow and Show more at least 44px tall without overlap", async ({
    page,
  }) => {
    await open(page, "?drawer=1&many=101");
    await page.evaluate(() => {
      document.documentElement.style.fontSize = "15px";
    });
    await nextFrames(page, 2);
    await setShowWorkers(page, true);
    await page
      .getByRole("button", { name: "Show workers of Many workers" })
      .click();

    const firstWorker = workerRowOf(page, "wp-many-worker-100");
    const firstWorkerBox = await boxOf(firstWorker);
    expect(firstWorkerBox.height).toBeGreaterThanOrEqual(44);
    const firstMore = page.getByRole("button", { name: "Show 50 more" });
    await firstMore.scrollIntoViewIfNeeded();
    await firstMore.click();

    const workerWithChild = workerRowOf(page, "wp-many-worker-50");
    const arrow = page.getByRole("button", {
      name: "Show workers of Many worker 50",
    });
    await expect(arrow).toBeVisible();
    const more = page.getByRole("button", { name: "Show 1 more" });
    await workerWithChild.scrollIntoViewIfNeeded();
    const workerWithChildBox = await boxOf(workerWithChild);
    const arrowBox = await boxOf(arrow);
    expect(workerWithChildBox.height).toBeGreaterThanOrEqual(44);
    expect(arrowBox.height).toBeGreaterThanOrEqual(44);
    const hitTargets = await page.evaluate(
      ({ row, disclosure }) => ({
        row: document
          .elementFromPoint(row.x, row.y)
          ?.closest("[data-testid='task-panel-worker-row']")
          ?.getAttribute("data-chat-id"),
        arrow: document
          .elementFromPoint(disclosure.x, disclosure.y)
          ?.closest("button")
          ?.getAttribute("aria-label"),
      }),
      {
        row: {
          x: workerWithChildBox.x + workerWithChildBox.width / 2,
          y: workerWithChildBox.y + workerWithChildBox.height / 2,
        },
        disclosure: {
          x: arrowBox.x + arrowBox.width / 2,
          y: arrowBox.y + arrowBox.height / 2,
        },
      },
    );
    expect(hitTargets.row).toBe("wp-many-worker-50");
    expect(hitTargets.arrow).toBe("Show workers of Many worker 50");
    await scrollerOf(page).evaluate((element) => {
      element.scrollTop = element.scrollHeight;
    });
    const lastWorker = workerRowOf(page, "wp-many-worker-01");
    await expect(lastWorker).toBeVisible();
    const workerBox = await boxOf(lastWorker);
    const moreBox = await boxOf(more);
    expect(moreBox.height).toBeGreaterThanOrEqual(44);
    expect(moreBox.y).toBeGreaterThanOrEqual(
      workerBox.y + workerBox.height - 0.5,
    );
  });
});

test.describe("desktop nested thread origins", () => {
  test.use({
    viewport: { width: 1280, height: 800 },
    colorScheme: "dark",
  });

  test("draws Y directly under X at the next thread depth", async ({
    page,
  }) => {
    await open(page, "?nested=active");

    const x = rowOf(page, "X");
    const y = rowOf(page, "Y");
    await expect(x).toBeVisible();
    await expect(y).toBeVisible();
    await expect(y).toHaveAttribute("data-chat-powers", "full");
    const ids = await page
      .getByTestId("task-panel-thread-row")
      .evaluateAll((rows) =>
        rows.map((row) => row.getAttribute("data-sidebar-node-id")),
      );
    expect(ids.indexOf("Y")).toBe(ids.indexOf("X") + 1);

    const xBox = await boxOf(x);
    const yBox = await boxOf(y);
    expect(yBox.y).toBeGreaterThanOrEqual(xBox.y + xBox.height - 0.5);
    expect(yBox.x).toBeGreaterThan(xBox.x);
  });

  test("flashes the revealed thread button while its worker arrow is present", async ({
    page,
  }) => {
    await page.emulateMedia({ reducedMotion: "no-preference" });
    await open(page, "");
    await setShowWorkers(page, true);
    const thread = rowOf(page, "wp-thread");
    await expect(thread).toBeVisible();
    await expect(
      page.getByRole("button", {
        name: "Show workers of Rollout timing question",
      }),
    ).toBeVisible();
    await page.evaluate(() => {
      if (!window.__botsPanelProbe)
        throw new Error("Bots reveal probe is missing");
      window.__botsPanelProbe.reveal("wp-thread");
    });
    await expect(thread).toHaveAttribute(
      "data-sidebar-reveal-highlighted",
      "true",
    );
    await expect
      .poll(() =>
        thread.evaluate((element) => getComputedStyle(element).animationName),
      )
      .toBe("pulse");
  });

  for (const variant of ["archived", "deleted"] as const) {
    test(`draws Y under B when X is ${variant}`, async ({ page }) => {
      await open(page, `?nested=${variant}`);

      await expect(rowOf(page, "B")).toBeVisible();
      await expect(rowOf(page, "X")).toHaveCount(0);
      const y = rowOf(page, "Y");
      await expect(y).toBeVisible();
      await expect(y).toHaveAttribute("data-chat-powers", "full");
      const yBox = await boxOf(y);
      const rootThreadBox = await boxOf(rowOf(page, "wp-thread"));
      expect(yBox.x).toBeCloseTo(rootThreadBox.x, 1);
    });
  }

  test("the worker elbow joins a thread row and its continuing rail", async ({
    page,
  }) => {
    await open(page, "");
    await setShowWorkers(page, true);
    const thread = rowOf(page, "wp-thread");
    await expect(thread).toBeVisible();

    await page
      .getByRole("button", { name: "Show workers of Rollout timing question" })
      .click();
    const rehearsal = workerRowOf(page, "wp-rehearsal");
    await expect(rehearsal).toBeVisible();
    await rehearsal.scrollIntoViewIfNeeded();
    const continuingRail = rehearsal
      .locator('xpath=ancestor::div[contains(@class,"ms-5.5")][1]')
      .locator(':scope > span[aria-hidden="true"][class*="border-s"]');
    await expect(continuingRail).toHaveCount(1);
    const continuingRailBox = await boxOf(continuingRail);
    const threadBox = await boxOf(thread);
    const rehearsalBox = await boxOf(rehearsal);
    expect(continuingRailBox.y).toBeLessThan(threadBox.y + threadBox.height);
    expect(continuingRailBox.y + continuingRailBox.height).toBeGreaterThan(
      rehearsalBox.y,
    );
    expect(rehearsalBox.y).toBeGreaterThanOrEqual(
      threadBox.y + threadBox.height - 0.5,
    );
    expect(rehearsalBox.x).toBeGreaterThan(threadBox.x);
    const railGeometry = await rehearsal.evaluate((element) => {
      const wrapper = element.closest('[class*="before:-start-3"]');
      if (!(wrapper instanceof HTMLElement))
        throw new Error("worker row has no elbow wrapper");
      const before = getComputedStyle(wrapper, "::before");
      const wrapperBox = wrapper.getBoundingClientRect();
      const borderBox = {
        left: wrapperBox.left + Number.parseFloat(before.left),
        top: wrapperBox.top + Number.parseFloat(before.top),
        width: Number.parseFloat(before.width),
        height: Number.parseFloat(before.height),
      };
      return {
        right: borderBox.left + borderBox.width,
        top: borderBox.top,
        bottom: borderBox.top + borderBox.height,
        wrapperLeft: wrapperBox.left,
        rowTop: element.getBoundingClientRect().top,
        borderLeftWidth: Number.parseFloat(before.borderLeftWidth),
        borderBottomWidth: Number.parseFloat(before.borderBottomWidth),
        borderLeftStyle: before.borderLeftStyle,
      };
    });
    expect(railGeometry.borderLeftWidth).toBeGreaterThan(0);
    expect(railGeometry.borderBottomWidth).toBeGreaterThan(0);
    expect(railGeometry.borderLeftStyle).toBe("solid");
    const elbowGap = railGeometry.wrapperLeft - railGeometry.right;
    expect(elbowGap).toBeGreaterThanOrEqual(0);
    expect(elbowGap).toBeLessThanOrEqual(4);
    expect(railGeometry.bottom).toBeGreaterThan(railGeometry.rowTop);
    expect(railGeometry.top).toBeLessThanOrEqual(
      threadBox.y + threadBox.height,
    );
  });

  test("the deepest worker title has room beside its arrow", async ({
    page,
  }) => {
    await open(page, "");
    await setShowWorkers(page, true);
    await page
      .getByRole("button", { name: "Show workers of Release reviewer" })
      .click();
    await page
      .getByRole("button", { name: "Show workers of Changelog checker" })
      .click();
    await page
      .getByRole("button", {
        name: "Show workers of Link validator for every page the release notes mention",
      })
      .click();

    const deepest = workerRowOf(page, "wp-links");
    await expect(deepest).toBeVisible();
    await deepest.scrollIntoViewIfNeeded();
    const title = deepest.getByText(
      "Link validator for every page the release notes mention",
      { exact: true },
    );
    const arrow = page.getByRole("button", {
      name: "Hide workers of Link validator for every page the release notes mention",
    });
    await expect(workerRowOf(page, "wp-anchor-check")).toBeVisible();
    await expect(title).toBeVisible();
    await expect(arrow).toBeVisible();
    const titleBox = await boxOf(title);
    const arrowBox = await boxOf(arrow);
    const deepestTitle = workerRowOf(page, "wp-anchor-check").getByText(
      "Anchor slug check",
      { exact: true },
    );
    await expect(deepestTitle).toBeVisible();
    const deepestTitleBox = await boxOf(deepestTitle);
    expect(titleBox.width).toBeGreaterThan(40);
    expect(deepestTitleBox.width).toBeGreaterThan(40);
    expect(titleBox.x + titleBox.width).toBeLessThanOrEqual(arrowBox.x);
    const hitTargets = await page.evaluate(
      ({ titlePoint, arrowPoint }) => {
        const titleHit = document.elementFromPoint(titlePoint.x, titlePoint.y);
        const arrowHit = document.elementFromPoint(arrowPoint.x, arrowPoint.y);
        return {
          title: titleHit
            ?.closest("[data-testid='task-panel-worker-row']")
            ?.getAttribute("data-chat-id"),
          arrow: arrowHit?.closest("button")?.getAttribute("aria-label"),
        };
      },
      {
        titlePoint: {
          x: titleBox.x + titleBox.width / 2,
          y: titleBox.y + titleBox.height / 2,
        },
        arrowPoint: {
          x: arrowBox.x + arrowBox.width / 2,
          y: arrowBox.y + arrowBox.height / 2,
        },
      },
    );
    expect(hitTargets.title).toBe("wp-links");
    expect(hitTargets.arrow).toBe(
      "Hide workers of Link validator for every page the release notes mention",
    );
  });

  test("the phone drawer caps nested worker indentation at two levels", async ({
    page,
  }) => {
    await open(page, "?drawer=1");
    await setShowWorkers(page, true);
    await page
      .getByRole("button", { name: "Show workers of Release reviewer" })
      .click();
    const changelog = workerRowOf(page, "wp-changelog");
    await expect(changelog).toBeVisible();
    await changelog.scrollIntoViewIfNeeded();
    await page
      .getByRole("button", { name: "Show workers of Changelog checker" })
      .click();

    const links = workerRowOf(page, "wp-links");
    await expect(links).toBeVisible();
    await links.scrollIntoViewIfNeeded();
    const changelogBox = await boxOf(changelog);
    const linksBox = await boxOf(links);
    expect(linksBox.x).toBeCloseTo(changelogBox.x, 0);

    const title = links.getByText(
      "Link validator for every page the release notes mention",
      { exact: true },
    );
    const arrow = page.getByRole("button", {
      name: "Show workers of Link validator for every page the release notes mention",
    });
    await expect(title).toBeVisible();
    await expect(arrow).toBeVisible();
    const titleBox = await boxOf(title);
    const arrowBox = await boxOf(arrow);
    expect(titleBox.x + titleBox.width).toBeLessThanOrEqual(arrowBox.x);
  });
});

test.describe("Needs you in the worker outline", () => {
  test.use({ hasTouch: true });
  for (const id of ["wp-deps", "wp-thread", "wp-release-bot"]) {
    test(`hovering the mark on ${id} shows the request and clicking it opens the chat`, async ({
      page,
    }) => {
      await open(page, `?pending=all&approval=${id}`);
      await setShowWorkers(page, true);
      const mark = page
        .getByTestId(
          id === "wp-release-bot"
            ? "bot-needs-you-label"
            : "thread-needs-you-glyph",
        )
        .filter({ visible: true })
        .first();
      await expect(mark).toBeVisible();
      const box = await boxOf(mark);
      const x = box.x + box.width / 2;
      const y = box.y + box.height / 2;
      await page.mouse.move(x, y);
      await expect(
        page.getByRole("tooltip", {
          name: "Needs you: approve an action",
          exact: true,
        }),
      ).toBeVisible();
      await page.mouse.click(x, y);
      await expect
        .poll(async () => (await touchOutcomes(page)).openedChatIds)
        .toContain(id);
    });
  }
  for (const id of ["wp-deps", "wp-thread", RELEASE_BOT]) {
    test(`the ${id} title shows the same request on hover and focus`, async ({
      page,
    }) => {
      await open(page, `?pending=all&approval=${id}`);
      await setShowWorkers(page, true);
      let button: Locator;
      if (id === RELEASE_BOT)
        button = page.getByRole("button", {
          name: "Release helper",
          exact: true,
        });
      else if (id === "wp-thread") button = rowOf(page, id);
      else button = workerRowOf(page, id);
      const reason = page.getByRole("tooltip", {
        name: "Needs you: approve an action",
        exact: true,
      });
      // A thread's button spans the row. Its middle can be the disclosure.
      const name =
        id === "wp-thread"
          ? page.getByText("Rollout timing question", { exact: true })
          : button;
      const box = await boxOf(name);
      await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
      await expect(reason).toBeVisible();
      await page.keyboard.press("Escape");
      await expect(reason).toHaveCount(0);
      await button.focus();
      await expect(reason).toBeVisible();
      if (id !== RELEASE_BOT)
        await expect(button).toHaveAccessibleDescription(
          /^(?!.*approve an action.*approve an action).*Needs you: approve an action/,
        );
    });
  }
  test("tapping the worker mark opens the worker", async ({ page }) => {
    await open(page, "?pending=all&approval=wp-deps");
    await setShowWorkers(page, true);
    const box = await boxOf(page.getByTestId("thread-needs-you-glyph"));
    await page.touchscreen.tap(box.x + box.width / 2, box.y + box.height / 2);
    await expect
      .poll(async () => (await touchOutcomes(page)).openedChatIds)
      .toContain("wp-deps");
  });
});
