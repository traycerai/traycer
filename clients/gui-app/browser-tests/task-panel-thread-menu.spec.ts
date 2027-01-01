import { copyFile, mkdir } from "node:fs/promises";
import path from "node:path";

import {
  expect,
  test,
  type Locator,
  type Page,
  type TestInfo,
} from "@playwright/test";

import { fixture, nextFrames } from "./support/fixtures.ts";
import type { TileSnapshot } from "./support/task-panel-probe-globals";
import { expectBotsMenuLayout } from "./support/bots-menu.ts";

// A thread's own menu in the Bots panel: Rename, Copy ID, Archive, Share with task and
// Delete, from a right-click and from the row's "..." at the desktop width
// (1280, the "..." shown on hover or focus), and in the phone's drawer (390,
// the trigger undrawn and a long press opening the menu). With Show
// archived on, an archived thread has its own muted row under its bot. The
// drawer's Bots heading menu offers Workers in 3D and Office. Visibility, hover, touch and the
// picture are the claims, so a real browser; the entries, their order and what
// each one sends are pinned in `task-panel-thread-menu.test.tsx`.
//
// Pictures (dark), saved with the test's output path and, when
// THREAD_MENU_SHOTS_DIR is set, there too: thread-menu-1280.png,
// thread-menu-context-1280.png, thread-menu-390.png, show-archived-1280.png,
// show-archived-390.png and task-menu-office-390.png.

const SHOTS_DIR = process.env.THREAD_MENU_SHOTS_DIR;
const THREAD = "task-panel-tabs-thread";
const ARCHIVED_THREAD = "task-panel-tabs-archived-thread";
const THREAD_ENTRIES = [
  "Rename",
  "Copy ID",
  "Archive",
  "Share with task",
  "Delete",
];
const ARCHIVED_ENTRIES = [
  "Rename",
  "Copy ID",
  "Unarchive",
  "Share with task",
  "Delete",
];
const WORKER = "task-panel-tabs-worker";
const LONG_THREAD_TITLE =
  "Review thread with a title long enough to truncate in the delete confirmation";

test.use({ locale: "en-US", timezoneId: "UTC" });

async function openPanel(
  page: Page,
  query: string,
  drawer: boolean,
): Promise<void> {
  await page.clock.setFixedTime(new Date("2026-01-15T12:00:00Z"));
  await page.goto(
    `${fixture("task-panel-tabs")}?drawer=${drawer ? "1" : "0"}&theme=dark&thread=1&many=0${query}`,
  );
  await page.waitForFunction(() => window.__taskPanelProbe !== undefined);
  await expect(page.locator("html")).toHaveClass(/\bdark\b/);
  await expect(threadRow(page, THREAD)).toBeVisible();
  await nextFrames(page, 4);
}

function threadRow(page: Page, id: string): Locator {
  return page.getByTestId(`task-panel-thread-menu-host-${id}`);
}

function moreButton(page: Page, id: string): Locator {
  return page.getByTestId(`epic-sidebar-more-${id}`);
}

function opacityOf(target: Locator): Promise<number> {
  return target.evaluate((node) => Number(getComputedStyle(node).opacity));
}

async function activeTile(page: Page): Promise<TileSnapshot | null> {
  const tile = await page.evaluate(() => window.__taskPanelProbe?.activeTile());
  if (tile === undefined) throw new Error("task panel tile probe is missing");
  return tile;
}

async function readTargetViewTabId(page: Page): Promise<string> {
  const id = await page.evaluate(() => window.__taskPanelProbe?.viewTabId());
  if (id === undefined) throw new Error("task panel view-tab probe is missing");
  return id;
}

async function expectOneActiveTile(
  page: Page,
  expected: {
    readonly type: string;
    readonly id: string;
    readonly viewTabId: string;
  },
): Promise<TileSnapshot> {
  await expect.poll(() => activeTile(page)).toMatchObject(expected);
  const active = await activeTile(page);
  if (active === null) throw new Error("expected an active destination tile");
  const matching = await page.evaluate(
    ({ type, id }) =>
      (window.__taskPanelProbe?.targetTiles() ?? []).filter(
        (tile) => tile.type === type && tile.id === id,
      ),
    expected,
  );
  expect(matching).toEqual([active]);
  return active;
}

async function expectMenuNames(
  page: Page,
  names: ReadonlyArray<string>,
): Promise<void> {
  const menu = page.getByRole("menu");
  await expect(menu).toBeVisible();
  const items = menu.getByRole("menuitem");
  await expect(items).toHaveCount(names.length);
  for (const [index, name] of names.entries()) {
    await expect(items.nth(index)).toHaveAccessibleName(name);
  }
}

async function picture(
  page: Page,
  testInfo: TestInfo,
  name: string,
): Promise<void> {
  const shot = testInfo.outputPath(`${name}.png`);
  await page.screenshot({ path: shot });
  await testInfo.attach(name, { path: shot, contentType: "image/png" });
  if (SHOTS_DIR === undefined) return;
  await mkdir(SHOTS_DIR, { recursive: true });
  await copyFile(shot, path.join(SHOTS_DIR, `${name}.png`));
}

/** A touch press held until the menu it opens is up, then released. */
async function longPress(target: Locator): Promise<void> {
  const box = await target.boundingBox();
  if (box === null) throw new Error("the row has no box");
  const init = {
    pointerType: "touch",
    pointerId: 7,
    isPrimary: true,
    clientX: box.x + box.width / 2,
    clientY: box.y + box.height / 2,
  };
  await target.dispatchEvent("pointerdown", init);
  await expect(target.page().getByRole("menu")).toBeVisible();
  await target.dispatchEvent("pointerup", init);
}

function workerRow(page: Page): Locator {
  return page.getByTestId(`task-panel-worker-menu-host-${WORKER}`);
}

/** The nested task's Bots list with Show workers on. */
async function openWorkers(page: Page, drawer: boolean): Promise<void> {
  await openPanel(page, "&view=bots&tree=1", drawer);
  await page.getByTestId("task-panel-bots-filter").click();
  await page.getByRole("menuitemcheckbox", { name: "Show workers" }).click();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("menu")).toBeHidden();
  await expect(workerRow(page)).toBeVisible();
}

async function menuEntries(page: Page): Promise<ReadonlyArray<string>> {
  const menu = page.getByRole("menu");
  await expect(menu).toBeVisible();
  return menu.getByRole("menuitem").allTextContents();
}

async function expectWorkerDeletion(dialog: Locator): Promise<void> {
  await expect(dialog).toContainText(
    'This will delete the thread and the worker "Release reviewer". This action cannot be undone.',
  );
  await expect(dialog.getByRole("checkbox")).toHaveCount(0);
  const action = dialog.getByRole("button", { name: "Delete both" });
  await expect(action).toBeEnabled();
  await expect(action).toBeInViewport();
}

test.describe("desktop, 1280 wide", () => {
  test.use({ viewport: { width: 1280, height: 800 } });

  test("a right-click on a thread opens its menu, with Copy ID and no New child agent", async ({
    page,
  }, testInfo) => {
    await openPanel(page, "&view=bots", false);

    await threadRow(page, THREAD).click({ button: "right" });

    await expectMenuNames(page, THREAD_ENTRIES);
    const shareItem = page.getByRole("menuitem", {
      name: "Share with task",
      exact: true,
    });
    await expect(shareItem).toBeEnabled();
    await picture(page, testInfo, "thread-menu-context-1280");
  });

  test("Delete names the full thread and its worker while truncating the visible title", async ({
    page,
  }) => {
    await openPanel(page, "&view=bots&longThreadTitle=1", false);

    await threadRow(page, THREAD).click({ button: "right" });
    await page.getByRole("menuitem", { name: "Delete", exact: true }).click();

    const dialog = page.getByRole("dialog");
    const heading = dialog.getByRole("heading", {
      name: `Delete thread "${LONG_THREAD_TITLE}"?`,
    });
    await expect(heading).toBeVisible();
    const visibleTitle = heading.locator("span.truncate");
    await expect(visibleTitle).toHaveText(LONG_THREAD_TITLE);
    await expect
      .poll(() =>
        visibleTitle.evaluate((element) => {
          const style = getComputedStyle(element);
          return (
            element.scrollWidth > element.clientWidth &&
            style.textOverflow === "ellipsis" &&
            style.whiteSpace === "nowrap"
          );
        }),
      )
      .toBe(true);

    await expectWorkerDeletion(dialog);
  });

  test("holding Space on Delete both cannot approve a worker arriving during the press", async ({
    page,
  }) => {
    await openPanel(page, "&view=bots", false);
    await threadRow(page, THREAD).click({ button: "right" });
    await page.getByRole("menuitem", { name: "Delete", exact: true }).click();
    const dialog = page.getByRole("dialog");
    await dialog.getByRole("button", { name: "Delete both" }).focus();
    await page.keyboard.down("Space");
    await page.evaluate(() => window.__taskPanelProbe?.addThreadWorker());
    const updated = dialog.getByRole("button", { name: "Delete all 3" });
    await expect(updated).toBeVisible();
    await page.keyboard.up("Space");
    await expect(updated).not.toBeFocused();
    await expect(updated).toBeEnabled();
    await expect(dialog.getByRole("alert")).toHaveCount(0);
  });

  test("the row's ... is drawn on hover and focus, and opens the same menu", async ({
    page,
  }, testInfo) => {
    await openPanel(page, "&view=bots", false);
    const more = moreButton(page, THREAD);
    const idleTime = threadRow(page, THREAD).getByTestId("chat-row-idle-time");

    expect(await opacityOf(more)).toBe(0);
    await expect(idleTime).toBeVisible();
    await threadRow(page, THREAD).hover();
    await expect.poll(() => opacityOf(more)).toBe(1);
    await expect(idleTime).toBeHidden();

    await more.click();
    await expectMenuNames(page, THREAD_ENTRIES);
    await expect(idleTime).toBeHidden();
    await picture(page, testInfo, "thread-menu-1280");
  });

  test("the ... is reached by the keyboard", async ({ page }) => {
    await openPanel(page, "&view=bots", false);
    const idleTime = threadRow(page, THREAD).getByTestId("chat-row-idle-time");

    await expect(idleTime).toBeVisible();
    await moreButton(page, THREAD).focus();

    await expect.poll(() => opacityOf(moreButton(page, THREAD))).toBe(1);
    await expect(idleTime).toBeHidden();
  });

  test("Show archived lists an archived thread under its bot, muted, with Unarchive and Delete, beside the N archived threads line", async ({
    page,
  }, testInfo) => {
    await openPanel(page, "&view=bots&archived=1", false);

    const archivedRows = page.getByTestId("task-panel-archived-thread-row");
    const archived = archivedRows.filter({ hasText: "Old review thread" });
    await expect(archived).toHaveCount(1);
    await expect(archivedRows.filter({ hasText: "Many hit" })).toHaveCount(0);
    await expect(
      page.getByTestId("task-panel-archived-threads-row"),
    ).toHaveText("1 archived thread");
    await threadRow(page, ARCHIVED_THREAD).click({ button: "right" });
    await expectMenuNames(page, ARCHIVED_ENTRIES);
    await picture(page, testInfo, "show-archived-1280");
  });
});

test("Copy ID writes the addressed chat from both menus of each Bots row", async ({
  page,
}) => {
  await page.addInitScript(() => {
    Object.defineProperty(navigator, "clipboard", {
      value: {
        writeText: (id: string) => {
          document.body.dataset.copiedId = id;
          return Promise.resolve();
        },
      },
    });
  });
  await openWorkers(page, false);
  const bot = "task-panel-tabs-bot";
  for (const [id, row] of [
    [bot, page.getByTestId(`task-panel-bot-menu-host-${bot}`)],
    [THREAD, threadRow(page, THREAD)],
    [WORKER, workerRow(page)],
  ] as const) {
    for (const trigger of ["more", "context"]) {
      await page.evaluate(() => {
        delete document.body.dataset.copiedId;
      });
      await row.hover();
      if (trigger === "more") await moreButton(page, id).click();
      else await row.click({ button: "right" });
      await page
        .getByRole("menuitem", { name: "Copy ID", exact: true })
        .click();
      await expect(page.locator("body")).toHaveAttribute("data-copied-id", id);
      await expect(page.getByRole("menu")).toBeHidden();
    }
  }
});

test.describe("a worker's row, 1280 wide", () => {
  test.use({ viewport: { width: 1280, height: 800 } });

  test("the ... is drawn on hover, and opens what a right-click opens", async ({
    page,
  }) => {
    await openWorkers(page, false);
    const more = moreButton(page, WORKER);
    expect(await opacityOf(more)).toBe(0);

    await workerRow(page).hover();
    await expect.poll(() => opacityOf(more)).toBe(1);
    await more.click();
    const fromMore = await menuEntries(page);
    expect(fromMore).toEqual(
      expect.arrayContaining(["Rename", "Copy ID", "Archive", "Delete"]),
    );
    await page.keyboard.press("Escape");
    await expect(page.getByRole("menu")).toBeHidden();

    await workerRow(page).click({ button: "right" });
    expect(await menuEntries(page)).toEqual(fromMore);
  });

  test("Rename edits the name in the row", async ({ page }) => {
    await openWorkers(page, false);
    await workerRow(page).click({ button: "right" });
    await page.getByRole("menuitem", { name: "Rename", exact: true }).click();

    const input = page.getByTestId(`task-panel-worker-rename-input-${WORKER}`);
    await expect(input).toBeFocused();
    await expect(input).toHaveValue("Run the migration");
    await input.press("Escape");
    await expect(input).toHaveCount(0);
    await expect(workerRow(page)).toContainText("Run the migration");
  });
});

test.describe("a worker's row in the phone drawer, 390 wide", () => {
  test.use({
    viewport: { width: 390, height: 740 },
    isMobile: true,
    hasTouch: true,
    deviceScaleFactor: 1,
  });

  // The real drawer, on a page whose tile in front never changes: what a bot
  // already in front looks like to it.
  test("a long press opens the menu, and Message closes the drawer", async ({
    page,
  }) => {
    await page.goto(`${fixture("task-column")}?drawer`);
    await page.waitForFunction(() => window.__taskColumnProbe !== undefined);
    const drawer = page.getByTestId("mobile-task-panel-drawer");
    await drawer.getByTestId("task-panel-bots-filter").tap();
    await page.getByRole("menuitemcheckbox", { name: "Show workers" }).tap();
    await page.keyboard.press("Escape");
    await expect(page.getByRole("menu")).toBeHidden();

    const botOpened = (): Promise<boolean | undefined> =>
      page.evaluate(() =>
        window.__taskColumnProbe
          ?.openedTiles()
          .includes("chat:task-column-bot"),
      );
    expect(await botOpened()).toBe(false);

    await longPress(
      drawer.getByTestId("task-panel-worker-menu-host-task-column-agent"),
    );
    await page.getByRole("menuitem", { name: "Message Release helper" }).tap();

    await expect(drawer).toHaveCount(0);
    await expect.poll(botOpened).toBe(true);
  });
});

test.describe("phone drawer, 390 wide", () => {
  test.use({
    viewport: { width: 390, height: 740 },
    isMobile: true,
    hasTouch: true,
    deviceScaleFactor: 1,
  });

  test("the trigger is undrawn on touch, and a bare click opens its menu", async ({
    page,
  }, testInfo) => {
    await openPanel(page, "&view=bots", true);
    const more = moreButton(page, THREAD);

    await expect(more.locator("svg")).toHaveCount(0);
    expect(
      await more.evaluate((node) => getComputedStyle(node).pointerEvents),
    ).toBe("none");
    await more.evaluate((node) =>
      node.dispatchEvent(
        new MouseEvent("click", {
          bubbles: true,
          cancelable: true,
        }),
      ),
    );

    await expectMenuNames(page, THREAD_ENTRIES);
    await picture(page, testInfo, "thread-menu-390");
  });

  test("a long press opens the menu and Delete shows both targets", async ({
    page,
  }) => {
    await openPanel(page, "&view=bots", true);

    await longPress(threadRow(page, THREAD));

    await expect(moreButton(page, THREAD)).toHaveAttribute(
      "aria-expanded",
      "true",
    );
    await expectMenuNames(page, THREAD_ENTRIES);
    await page.getByRole("menuitem", { name: "Delete", exact: true }).tap();
    const dialog = page.getByRole("dialog", {
      name: 'Delete thread "Review thread"?',
    });
    await expectWorkerDeletion(dialog);
    await dialog.getByRole("button", { name: "Cancel" }).tap();
    await expect(dialog).toBeHidden();
    await expect(threadRow(page, THREAD)).toBeVisible();
  });

  test("Show archived lists the archived thread, with its menu", async ({
    page,
  }, testInfo) => {
    await openPanel(page, "&view=bots&archived=1", true);

    await expect(
      page
        .getByTestId("task-panel-archived-thread-row")
        .filter({ hasText: "Old review thread" }),
    ).toHaveCount(1);
    const archived = page
      .getByTestId("task-panel-archived-thread-row")
      .filter({ hasText: "Old review thread" });
    await longPress(archived);
    await expectMenuNames(page, ARCHIVED_ENTRIES);
    await picture(page, testInfo, "show-archived-390");
  });

  test("pressing a new and already-front worker closes the drawer", async ({
    page,
  }) => {
    await openPanel(page, "&view=bots&tree=1", true);
    await page.getByTestId("task-panel-bots-filter").tap();
    await page.getByRole("menuitemcheckbox", { name: "Show workers" }).tap();
    await page.keyboard.press("Escape");
    await expect(page.getByRole("menu")).toBeHidden();

    const worker = page.locator(
      '[data-testid="task-panel-worker-row"][data-chat-id="task-panel-tabs-worker"]',
    );
    await expect(worker).toBeVisible();
    const targetViewTabId = await readTargetViewTabId(page);
    expect(
      await page.evaluate(() =>
        window.__taskPanelProbe
          ?.targetTiles()
          .filter(
            (tile) =>
              tile.type === "chat" && tile.id === "task-panel-tabs-worker",
          ),
      ),
    ).toEqual([]);
    await worker.tap();
    await expect(page.getByTestId("task-panel-drawer-closed")).toHaveCount(1);
    const first = await expectOneActiveTile(page, {
      viewTabId: targetViewTabId,
      type: "chat",
      id: "task-panel-tabs-worker",
    });

    await page.evaluate(() => window.__taskPanelProbe?.reopenDrawer());
    await expect(worker).toBeVisible();
    await worker.tap();
    await expect(page.getByTestId("task-panel-drawer-closed")).toHaveCount(1);
    expect(
      await expectOneActiveTile(page, {
        viewTabId: targetViewTabId,
        type: "chat",
        id: "task-panel-tabs-worker",
      }),
    ).toEqual(first);
  });

  for (const choice of [
    {
      label: "Workers in 3D",
      type: "bots-depth",
      id: "bots-depth:task-panel-tabs-epic",
    },
    {
      label: "Office",
      type: "comm-graph",
      id: "comm-graph:task-panel-tabs-epic",
    },
  ]) {
    test(`the Bots heading opens ${choice.label} in this view tab once`, async ({
      page,
    }) => {
      await openPanel(page, "&view=bots", true);
      await page.getByTestId("task-panel-more").tap();
      await expect(
        page.getByTestId("epic-sidebar-more-open-comm-graph"),
      ).toHaveCount(0);
      await page.keyboard.press("Escape");
      let officeMenuCaptured = false;
      const pick = async () => {
        const botsMore = page.getByTestId("task-panel-bots-more");
        await botsMore.tap();
        const item = page.getByRole("menuitem", { name: choice.label });
        await expect(item).toBeVisible();
        if (choice.label === "Office" && !officeMenuCaptured) {
          await picture(page, test.info(), "bots-menu-office-390");
          officeMenuCaptured = true;
        }
        await item.tap();
        await expect(page.getByTestId("task-panel-drawer-closed")).toHaveCount(
          1,
        );
      };
      const targetId = await readTargetViewTabId(page);
      expect(
        await page.evaluate(
          ({ type, id }) =>
            window.__taskPanelProbe
              ?.targetTiles()
              .filter((tile) => tile.type === type && tile.id === id),
          { type: choice.type, id: choice.id },
        ),
      ).toEqual([]);
      await pick();
      const first = await expectOneActiveTile(page, {
        viewTabId: targetId,
        type: choice.type,
        id: choice.id,
      });

      await page.evaluate(() => window.__taskPanelProbe?.reopenDrawer());
      await expect(page.getByTestId("task-panel-bots-more")).toBeVisible();
      await pick();
      expect(
        await expectOneActiveTile(page, {
          viewTabId: targetId,
          type: choice.type,
          id: choice.id,
        }),
      ).toEqual(first);
    });
  }

  for (const rootSize of [15, 16]) {
    test(`keeps every Bots menu row one line in the phone drawer at ${rootSize}px`, async ({
      page,
    }) => {
      await page.setViewportSize({ width: 320, height: 844 });
      await openPanel(page, "&view=bots", true);
      await page.evaluate((size) => {
        document.documentElement.style.fontSize = `${String(size)}px`;
      }, rootSize);
      await expectBotsMenuLayout(page, "tap");
    });
  }
});
