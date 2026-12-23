import { expect, test, type Locator, type Page } from "@playwright/test";

import { fixture, nextFrames } from "./support/fixtures.ts";

// The Bots panel in the desktop column (1280 wide) and in the phone's drawer
// (390 wide), both dark: bots and the threads each person started under them,
// and no worker row, though workers (one of them failed) are in the task.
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
      readonly failed: (chatIds: ReadonlyArray<string>) => void;
      readonly reveal: (chatId: string) => void;
      readonly openedChatIds: () => ReadonlyArray<string>;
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
  await expect(page.getByTestId("task-panel-bot-row").first()).toBeVisible();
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

/** The scrolling element the Bots list is drawn in. */
function scrollerOf(page: Page): Locator {
  return page
    .getByTestId("task-panel-bots")
    .locator("xpath=ancestor::*[contains(@class,'overflow-y-auto')][1]");
}

/** No worker of the task is drawn anywhere in the Bots panel. */
async function expectNoWorkerRow(page: Page): Promise<void> {
  for (const id of WORKERS) {
    await expect(rowOf(page, id), id).toHaveCount(0);
  }
  // A failed worker marks its bot's row, never a row of its own.
  await expect(
    page
      .getByTestId("side-tab-failed-chip")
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
      // The failed worker's bot marks one Failed label (the chip, or its icon
      // where the marks fold); the other bot has none.
      const label =
        '[data-testid="side-tab-failed-chip"], [data-testid="bot-failed-glyph"]';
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

    test("opens a filter menu of one item, Show archived, inside the screen", async ({
      page,
    }, testInfo) => {
      await open(page, form.query);
      await page.getByTestId("task-panel-bots-filter").first().click();

      const menu = page.getByRole("menu");
      await expect(menu).toBeVisible();
      await expect(page.getByRole("menuitemcheckbox")).toHaveCount(1);
      await expect(
        page.getByRole("menuitemcheckbox", { name: "Show archived" }),
      ).toBeVisible();
      await expect(
        page.getByRole("menuitemcheckbox", { name: "Show workers" }),
      ).toHaveCount(0);
      await expect(
        page.getByRole("menuitemcheckbox", { name: "Working only" }),
      ).toHaveCount(0);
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
      await expect(
        archivedRow.getByRole("button", { name: "Restore" }),
      ).toBeVisible();
      await park(page);
      await page.screenshot({
        path: testInfo.outputPath("c-show-archived-on.png"),
      });
    });
  });
}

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
      page.getByRole("menuitemcheckbox", { name: "Show archived" }),
    ]) {
      const optionBox = await boxOf(option);
      expect(optionBox.height).toBeGreaterThanOrEqual(44);
    }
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
});
