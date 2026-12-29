import { expect, test, type Locator, type Page } from "@playwright/test";

import { centreOf, fixture, nextFrames } from "./support/fixtures.ts";

// A sideways wheel over the desktop task list, with an unread name far longer
// than the sidebar is wide: only real layout gives the list a sideways range.

// Short enough that the rows overflow, so the list scrolls down.
test.use({ viewport: { width: 900, height: 420 } });

const LONG_NAME =
  "A task name that runs on far past the edge of even the widest sidebar, so its end is always cut";

async function openList(page: Page, widthPx: number): Promise<void> {
  await page.goto(
    `${fixture("side-tab-strip")}?edge=left&tasks=marks&names=1&unread=1`,
  );
  await page.waitForFunction("window.__sideTabStripProbe?.ready === true");
  await page.evaluate(
    ([name, width]) => {
      const probe = (
        window as Window & {
          __sideTabStripProbe?: {
            setWidth: (widthPx: number) => void;
            renameTask: (epicId: string, name: string) => void;
          };
        }
      ).__sideTabStripProbe;
      if (probe === undefined) throw new Error("the strip probe is missing");
      probe.setWidth(width);
      probe.renameTask("fixture-renamed", name);
    },
    [LONG_NAME, widthPx] as const,
  );
  await expect(page.getByText(LONG_NAME, { exact: true })).toBeAttached();
  await nextFrames(page, 4);
}

/** The list's furthest sideways and downward positions so far. */
async function trackScroll(list: Locator): Promise<void> {
  await list.evaluate((scroller) => {
    scroller.dataset.maxLeft = "0";
    scroller.addEventListener("scroll", () => {
      scroller.dataset.maxLeft = String(
        Math.max(Number(scroller.dataset.maxLeft), scroller.scrollLeft),
      );
    });
  });
}

/** Wheels over the list, and waits until it has scrolled further down. */
async function wheelDown(
  page: Page,
  list: Locator,
  deltaX: number,
): Promise<void> {
  const readTop = () => list.evaluate((scroller) => scroller.scrollTop);
  const before = await readTop();
  await page.mouse.wheel(deltaX, 40);
  await expect.poll(readTop).toBeGreaterThan(before);
}

/**
 * Wheels down and sideways at once over the list, then sideways alone, then
 * down, which shows that the one before it was handled.
 *
 * The first one has to scroll the list: on Linux, Chrome gives every wheel of a
 * pointer at rest to what took the first, and a sideways one first would go
 * past the list and take the others with it.
 */
async function expectOnlyScrollsDown(page: Page, list: Locator): Promise<void> {
  await trackScroll(list);
  const at = await centreOf(list);
  await page.mouse.move(at.x, at.y);
  await wheelDown(page, list, 120);
  await page.mouse.wheel(300, 0);
  await wheelDown(page, list, 0);
  await nextFrames(page, 4);
  await expect(list).toHaveAttribute("data-max-left", "0");
}

/** Puts a child twice the list's width in it. */
async function addWideChild(list: Locator): Promise<void> {
  await list.evaluate((scroller) => {
    const wide = document.createElement("div");
    wide.style.cssText = "flex: none; width: 200%; height: 1px";
    scroller.append(wide);
  });
}

// The narrowest sidebar, the default and the widest.
for (const widthPx of [192, 240, 400]) {
  test(`a long unread name leaves nothing to scroll sideways at ${String(widthPx)}`, async ({
    page,
  }, testInfo) => {
    await openList(page, widthPx);
    const list = page.getByRole("tablist", { name: "Open tabs" });
    const range = await list.evaluate(
      (scroller) => scroller.scrollWidth - scroller.clientWidth,
    );
    expect(range).toBe(0);
    await expectOnlyScrollsDown(page, list);
    await page.screenshot({ path: testInfo.outputPath("scrolled.png") });
  });
}

test("a child wider than the list cannot be reached by a wheel", async ({
  page,
}) => {
  await openList(page, 240);
  const list = page.getByRole("tablist", { name: "Open tabs" });
  await addWideChild(list);
  await expectOnlyScrollsDown(page, list);
});

test("nor in a section that scrolls on its own", async ({ page }) => {
  await page.goto(
    `${fixture("app-column-top")}?placement=left&account=1&history=1&wco=mac&host=1&listing=1&group=environment`,
  );
  await page.waitForFunction(() => window.__appColumnTopProbe !== undefined);
  await page.locator("main").waitFor();
  await page.evaluate(() => {
    window.__appColumnTopProbe?.openTabsAcrossSections(60, 59);
  });
  await expect(page.locator("[data-task-list-row]")).toHaveCount(60);
  const section = page
    .locator("[data-task-list-section]", {
      has: page.getByRole("button", { name: "acme, 59", exact: true }),
    })
    .locator("[data-task-list-section-body]");
  await addWideChild(section);
  await expectOnlyScrollsDown(page, section);
});
