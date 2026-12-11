import { expect, test, type Locator, type Page } from "@playwright/test";

import { fixture, nextFrames } from "./support/fixtures.ts";

// The task panel's tab row. In the phone's drawer each tab carries its name,
// is 44px tall, and the row scrolls sideways with its edges faded, as the tab
// switcher's categories do, and the shown tab is brought into the row's view
// without moving the focus. In the desktop column the tabs stay icon tiles
// named by a tooltip, in a row that does not scroll. Sizes and scrolling are
// the claims, so a real browser; which icon a tab draws and when the view's
// name shows at the row's end are DOM facts, pinned in
// `task-panel-agents-tab.test.tsx`.

declare global {
  interface Window {
    __taskPanelProbe?: { readonly showView: (view: string) => void };
  }
}

const SHOTS_DIR = process.env.MOBILE_S1_SHOTS_DIR;
const SIDE = process.env.MOBILE_S1_SIDE ?? "after";
const TABS = [
  ["bots", "Bots"],
  ["agents", "Agents"],
  ["artifacts", "Artifacts"],
  ["skills", "Skills"],
  ["threads", "Threads"],
  ["changes", "Changes"],
  ["open", "Open"],
] as const;

async function openPanel(page: Page, drawer: boolean): Promise<void> {
  await page.goto(`${fixture("task-panel-tabs")}?drawer=${drawer ? "1" : "0"}`);
  await page.waitForFunction(() => window.__taskPanelProbe !== undefined);
  await expect(page.getByTestId("task-panel-tab-bots")).toBeVisible();
  await nextFrames(page, 4);
}

/** The panel opened on `view`, as a reveal or the menu would leave it. */
async function openPanelOn(
  page: Page,
  drawer: boolean,
  view: string,
): Promise<void> {
  await page.goto(
    `${fixture("task-panel-tabs")}?drawer=${drawer ? "1" : "0"}&view=${view}`,
  );
  await page.waitForFunction(() => window.__taskPanelProbe !== undefined);
  await expect(tab(page, "open")).toBeAttached();
  await nextFrames(page, 4);
}

function tab(page: Page, id: string): Locator {
  return page.getByTestId(`task-panel-tab-${id}`);
}

function tabList(page: Page): Locator {
  return page.getByRole("tablist", { name: "In this task" });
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
      await openPanel(page, true);
      if (SHOTS_DIR !== undefined) {
        await page.screenshot({
          path: `${SHOTS_DIR}/fix2-${SIDE}-${String(width)}.png`,
          clip: { x: 0, y: 0, width, height: 220 },
        });
      }

      for (const [id, label] of TABS) {
        await expect(
          tab(page, id).getByText(label, { exact: true }),
        ).toBeVisible();
        const box = await tab(page, id).boundingBox();
        if (box === null) throw new Error(`${id} has no box`);
        expect(box.height).toBeGreaterThanOrEqual(43.5);
      }
    });

    test("the row scrolls sideways, not up, and every tab can be reached", async ({
      page,
    }) => {
      await openPanel(page, true);

      const scrolling = await scrollingOf(tabList(page));
      expect(scrolling.scrollWidth).toBeGreaterThan(scrolling.clientWidth);
      expect(scrolling.scrollHeight).toBe(scrolling.clientHeight);
      for (const [id] of TABS) {
        await tab(page, id).scrollIntoViewIfNeeded();
        await expect(tab(page, id)).toBeInViewport({ ratio: 0.9 });
        await tab(page, id).click();
        await expect(tab(page, id)).toHaveAttribute("aria-selected", "true");
      }
    });

    test("a panel opened on the last tab brings it into the row's view, without moving focus or the drawer", async ({
      page,
    }) => {
      await openPanelOn(page, true, "open");

      await expect(tab(page, "open")).toBeInViewport({ ratio: 0.9 });
      const shownLast = await tabList(page).evaluate((node) => node.scrollLeft);
      expect(shownLast).toBeGreaterThan(0);
      // Only the row scrolled: the focus is not on the tab, and the drawer,
      // the page and the drawer's own scroll are where they were.
      expect(
        await tab(page, "open").evaluate(
          (node) => node === document.activeElement,
        ),
      ).toBe(false);
      const column = page.getByTestId("task-panel-column");
      expect((await column.boundingBox())?.x).toBe(0);
      expect(await column.evaluate((node) => node.scrollLeft)).toBe(0);
      expect(
        await page.evaluate(() => document.documentElement.scrollLeft),
      ).toBe(0);

      await page.evaluate(() => {
        window.__taskPanelProbe?.showView("bots");
      });
      await expect(tab(page, "bots")).toBeInViewport({ ratio: 0.9 });
      // Back near the row's start: Bots is brought in, not left behind.
      expect(
        await tabList(page).evaluate((node) => node.scrollLeft),
      ).toBeLessThan(shownLast);
    });
  });
}

test.describe("desktop column", () => {
  test.use({ viewport: { width: 1280, height: 800 } });

  test("the tabs stay icon tiles with no visible name, in a row that does not scroll", async ({
    page,
  }) => {
    await openPanel(page, false);

    for (const [id, label] of TABS) {
      await expect(tab(page, id)).toHaveAttribute("aria-label", label);
      expect((await tab(page, id).innerText()).trim()).toBe("");
    }
    const scrolling = await scrollingOf(tabList(page));
    expect(scrolling.scrollWidth).toBeLessThanOrEqual(scrolling.clientWidth);
    await expect(page.getByTestId("task-panel-view-name")).toHaveCount(0);
    // Each tile is as large as it was before the drawer's tabs were named.
    for (const [id] of TABS) {
      const box = await tab(page, id).boundingBox();
      if (box === null) throw new Error(`${id} has no box`);
      expect(Math.abs(box.width - 31)).toBeLessThanOrEqual(1);
      expect(Math.abs(box.height - 36)).toBeLessThanOrEqual(1);
    }
  });

  test("a panel opened on the last tab leaves the row where it was", async ({
    page,
  }) => {
    await openPanelOn(page, false, "open");

    expect(await tabList(page).evaluate((node) => node.scrollLeft)).toBe(0);
  });
});
