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

// The phone drawer's tab row, which is the person's rail: one tab per panel,
// each carrying its name, 44px tall, in a row that scrolls sideways with its
// edges faded, and the shown tab is brought into the row's view without moving
// the focus. Sizes and scrolling are the claims, so a real browser; which
// panels the row lists, in what order, and what More holds are DOM facts,
// pinned in `task-panel-tab-row.test.tsx`. The last two tests are pictures of
// the drawer in the dark theme.

const SHOTS_DIR = process.env.MOBILE_S1_SHOTS_DIR;
const SIDE = process.env.MOBILE_S1_SIDE ?? "after";
/** The drawer, opened with the fixture's own query (`rail=`, `hide=`, `theme=`, `view=`). */
async function openDrawer(page: Page, query: string): Promise<void> {
  await page.goto(`${fixture("task-panel-tabs")}?drawer=1${query}`);
  await page.waitForFunction(() => window.__taskPanelProbe !== undefined);
  await expect(tabList(page)).toBeVisible();
  await nextFrames(page, 4);
}

function tab(page: Page, id: string): Locator {
  return page.getByTestId(`mobile-switcher-tab-${id}`);
}

function tabList(page: Page): Locator {
  return page.getByRole("tablist", { name: "Tab categories" });
}

/** The panels the row lists, in order. */
async function rowOrder(page: Page): Promise<ReadonlyArray<string>> {
  return page
    .locator("[data-testid^='mobile-switcher-tab-']")
    .evaluateAll((nodes) =>
      nodes.map((node) =>
        (node.getAttribute("data-testid") ?? "").replace(
          "mobile-switcher-tab-",
          "",
        ),
      ),
    );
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

interface Scrolling {
  readonly scrollWidth: number;
  readonly clientWidth: number;
  readonly scrollHeight: number;
  readonly clientHeight: number;
}

function scrollingOf(list: Locator): Promise<Scrolling> {
  return list.evaluate((node) => ({
    scrollWidth: node.scrollWidth,
    clientWidth: node.clientWidth,
    scrollHeight: node.scrollHeight,
    clientHeight: node.clientHeight,
  }));
}

for (const width of [360, 390] as const) {
  test.describe(`phone drawer, ${String(width)} wide`, () => {
    test.use({
      viewport: { width, height: 740 },
      isMobile: true,
      hasTouch: true,
      deviceScaleFactor: 1,
    });

    test("each tab shows its name and is 44px tall", async ({ page }) => {
      await openDrawer(page, "");
      if (SHOTS_DIR !== undefined) {
        await page.screenshot({
          path: `${SHOTS_DIR}/fix2-${SIDE}-${String(width)}.png`,
          clip: { x: 0, y: 0, width, height: 220 },
        });
      }

      const ids = await rowOrder(page);
      expect(ids.length).toBeGreaterThan(5);
      for (const id of ids) {
        await expect(tab(page, id)).toHaveText(/\S/);
        const box = await tab(page, id).boundingBox();
        if (box === null) throw new Error(`${id} has no box`);
        expect(box.height).toBeGreaterThanOrEqual(43.5);
      }
    });

    test("the row scrolls sideways, not up, and every tab can be reached", async ({
      page,
    }) => {
      await openDrawer(page, "");

      const scrolling = await scrollingOf(tabList(page));
      expect(scrolling.scrollWidth).toBeGreaterThan(scrolling.clientWidth);
      expect(scrolling.scrollHeight).toBe(scrolling.clientHeight);
      for (const id of await rowOrder(page)) {
        await tab(page, id).scrollIntoViewIfNeeded();
        await expect(tab(page, id)).toBeInViewport({ ratio: 0.9 });
        await tab(page, id).click();
        await expect(tab(page, id)).toHaveAttribute("aria-selected", "true");
      }
    });

    test("a panel opened on the last tab brings it into the row's view, without moving focus or the drawer", async ({
      page,
    }) => {
      await openDrawer(page, "");
      const order = await rowOrder(page);
      const last = order[order.length - 1] ?? "";
      const first = order[0] ?? "";
      await page.evaluate((panelId) => {
        window.__taskPanelProbe?.showPanel(panelId);
      }, last);

      await expect(tab(page, last)).toBeInViewport({ ratio: 0.9 });
      const shownLast = await tabList(page).evaluate((node) => node.scrollLeft);
      expect(shownLast).toBeGreaterThan(0);
      // Only the row scrolled: the focus is not on the tab, and the drawer,
      // the page and the drawer's own scroll are where they were.
      expect(
        await tab(page, last).evaluate(
          (node) => node === document.activeElement,
        ),
      ).toBe(false);
      const column = page.getByTestId("task-panel-column");
      expect((await column.boundingBox())?.x).toBe(0);
      expect(await column.evaluate((node) => node.scrollLeft)).toBe(0);
      expect(
        await page.evaluate(() => document.documentElement.scrollLeft),
      ).toBe(0);

      await page.evaluate((panelId) => {
        window.__taskPanelProbe?.showPanel(panelId);
      }, first);
      await expect(tab(page, first)).toBeInViewport({ ratio: 0.9 });
      // Back near the row's start: the first tab is brought in, not left behind.
      expect(
        await tabList(page).evaluate((node) => node.scrollLeft),
      ).toBeLessThan(shownLast);
    });
  });
}

test.describe("phone drawer rail row on touch, 390 wide", () => {
  test.use({
    viewport: { width: 390, height: 740 },
    isMobile: true,
    hasTouch: true,
    deviceScaleFactor: 1,
  });

  test("the drawer's head reads the title, More and Close, then the tab row, and Close closes the drawer", async ({
    page,
  }) => {
    await openDrawer(page, "");

    const [title, more, close, row] = await Promise.all([
      page.getByRole("heading", { name: "In this task" }).boundingBox(),
      page.getByTestId("task-panel-more").boundingBox(),
      page.getByTestId("task-panel-close").boundingBox(),
      tabList(page).boundingBox(),
    ]);
    if (title === null || more === null || close === null || row === null) {
      throw new Error("no layout");
    }
    expect(title.x + title.width).toBeLessThanOrEqual(more.x + 1);
    expect(more.x + more.width).toBeLessThanOrEqual(close.x + 1);
    expect(close.y + close.height).toBeLessThanOrEqual(row.y + 1);

    await page.getByTestId("task-panel-close").click();
    await expect(page.getByTestId("task-panel-drawer-closed")).toBeAttached();
  });

  test("More and its items are 44px touch targets", async ({ page }) => {
    // File Tree is off in the shipped layout, so it is the one under More.
    await openDrawer(page, "");
    const more = page.getByTestId("mobile-switcher-more");
    const moreBox = await more.boundingBox();
    if (moreBox === null) throw new Error("More has no box");
    expect(moreBox.width).toBeGreaterThanOrEqual(43.5);
    expect(moreBox.height).toBeGreaterThanOrEqual(43.5);

    await more.click();
    const item = page.getByTestId("mobile-switcher-more-file-tree");
    await expect(item).toBeVisible();
    // The layout height: the menu's opening scale would shave the drawn box.
    expect(
      await item.evaluate((node) =>
        node instanceof HTMLElement ? node.offsetHeight : 0,
      ),
    ).toBeGreaterThanOrEqual(44);
  });

  test("a panel opened from More is a selected, named tab that labels its body, after the drawer is closed and drawn again too", async ({
    page,
  }) => {
    await openDrawer(page, "");
    await page.getByTestId("mobile-switcher-more").click();
    await page.getByTestId("mobile-switcher-more-file-tree").click();

    for (const round of [0, 1]) {
      if (round === 1) {
        await page.getByTestId("task-panel-close").click();
        await expect(
          page.getByTestId("task-panel-drawer-closed"),
        ).toBeAttached();
        await page.evaluate(() => {
          window.__taskPanelProbe?.reopenDrawer();
        });
        await expect(tabList(page)).toBeVisible();
      }
      const shown = tab(page, "file-tree");
      await expect(shown).toHaveAttribute("aria-selected", "true");
      await expect(shown).toBeVisible();
      await expect(shown).toContainText("File Tree");
      const body = page.getByRole("tabpanel");
      await expect(body).toHaveCount(1);
      await expect(body).toHaveAttribute(
        "aria-labelledby",
        (await shown.getAttribute("id")) ?? "",
      );
    }
  });

  test("the shown tab is brought into view when the rail is reordered, and on a remount with it saved", async ({
    page,
  }) => {
    await openDrawer(page, "&showall=1&panel=bots");
    await expect(tab(page, "bots")).toBeInViewport({ ratio: 0.9 });

    await page.evaluate(() => {
      window.__taskPanelProbe?.reverseRail();
    });

    expect(await rowOrder(page)).toContain("bots");
    await expect(tab(page, "bots")).toHaveAttribute("aria-selected", "true");
    await expect(tab(page, "bots")).toBeInViewport({ ratio: 0.9 });

    await openDrawer(page, "&showall=1&panel=bots&rail=reversed");
    await expect(tab(page, "bots")).toBeInViewport({ ratio: 0.9 });
  });

  test("Browsers is the phone list, and its search field stays usable while typing", async ({
    page,
  }) => {
    await openDrawer(page, "&panel=browsers");
    const search = page.getByRole("textbox", { name: "Search browsers" });
    await expect(search).toBeVisible();

    await search.tap();
    await search.pressSequentially("zzz");

    await expect(search).toBeVisible();
    await expect(search).toHaveValue("zzz");
    await expect(search).toBeFocused();
  });
});

test.describe("phone drawer pictures, 390 wide, dark theme", () => {
  test.use({
    viewport: { width: 390, height: 740 },
    isMobile: true,
    hasTouch: true,
    deviceScaleFactor: 2,
  });

  test("picture: drawer with a rearranged rail, Artifacts first, opens on Bots", async ({
    page,
  }, testInfo) => {
    await openDrawer(page, "&rail=artifacts-first&theme=dark");
    await expect(page.locator("html")).toHaveClass(/\bdark\b/);

    const order = await rowOrder(page);
    expect(order[0]).toBe("artifacts");
    expect(order.indexOf("bots")).toBeGreaterThan(order.indexOf("artifacts"));
    // No panel is chosen, so the drawer opens on the default, Bots, whatever
    // the rail's order.
    await expect(tab(page, "bots")).toHaveAttribute("aria-selected", "true");
    await picture(page, testInfo, "drawer-rearranged-rail-dark-390");
  });

  test("picture: a switched-off panel under More, with the More menu open", async ({
    page,
  }, testInfo) => {
    await openDrawer(page, "&hide=sharing,terminals&theme=dark");
    await expect(page.locator("html")).toHaveClass(/\bdark\b/);
    expect(await rowOrder(page)).not.toContain("sharing");

    await page.getByTestId("mobile-switcher-more").click();
    await expect(
      page.getByTestId("mobile-switcher-more-sharing"),
    ).toBeVisible();
    await expect(
      page.getByTestId("mobile-switcher-more-terminals"),
    ).toBeVisible();
    await nextFrames(page, 4);
    await picture(page, testInfo, "drawer-more-menu-open-dark-390");
  });

  test("picture: the tile last open heads the drawer", async ({
    page,
  }, testInfo) => {
    await openDrawer(page, "&lastopen=1&theme=dark");
    await expect(page.locator("html")).toHaveClass(/\bdark\b/);

    const row = page.getByTestId("switcher-last-tile");
    await expect(row).toBeVisible();
    await expect(row).toContainText("Release plan");
    await expect(row).toContainText("Last open");
    await picture(page, testInfo, "drawer-last-open-dark-390");
  });
});
