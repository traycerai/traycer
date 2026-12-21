import { expect, test, type Locator, type Page } from "@playwright/test";

import {
  lastArchivedBot,
  scrollToLastArchivedBot,
} from "./support/archived-bots.ts";
import { fixture, nextFrames } from "./support/fixtures.ts";

// The Bots tab pages its archived bots three at a time, in the real task
// panel layout: more roots come in when the scrollport is scrolled down near
// its end, or when the first page leaves no scrollbar. A bot's archived
// threads are not paged by scrolling; only "Show more threads" reveals more.

function archivedRows(page: Page): Locator {
  return page.getByTestId("task-panel-archived-bot-row");
}

async function metrics(scrollport: Locator): Promise<{
  readonly scrollHeight: number;
  readonly clientHeight: number;
  readonly scrollTop: number;
}> {
  return scrollport.evaluate((element) => ({
    scrollHeight: element.scrollHeight,
    clientHeight: element.clientHeight,
    scrollTop: element.scrollTop,
  }));
}

async function openList(
  page: Page,
  query: string,
): Promise<{ readonly scrollport: Locator }> {
  await page.goto(`${fixture("task-panel-bots-resize")}${query}`);
  const scrollport = page.getByTestId("task-panel-bots-scrollport");
  await expect(archivedRows(page).first()).toBeVisible();
  // The first page fills the scrollport, then paging waits for a scroll.
  await expect
    .poll(async () => {
      const { scrollHeight, clientHeight } = await metrics(scrollport);
      return scrollHeight > clientHeight;
    })
    .toBe(true);
  await nextFrames(page, 3);
  return { scrollport };
}

test("the first page fills the scrollport and the real scroll range grows only when scrolled down near the end", async ({
  page,
}) => {
  const { scrollport } = await openList(page, "");
  const first = await metrics(scrollport);
  // Auto-fill stops as soon as there is a scrollbar: one page more than the
  // viewport needs, nowhere near all 90 bots.
  expect(first.scrollHeight).toBeLessThan(first.clientHeight * 2);
  await expect(lastArchivedBot(page)).toHaveCount(0);

  // Both pages fit inside the virtualizer's overscan. Count roots since
  // measuring a new row can adjust the scroll height without adding a page.
  const roots = archivedRows(page);
  const initialCount = await roots.count();
  await nextFrames(page, 3);
  await expect(roots).toHaveCount(initialCount);

  await scrollport.evaluate((element) => {
    element.scrollTop = element.scrollHeight;
  });
  await expect(roots).toHaveCount(initialCount + 3);
  await expect
    .poll(async () => (await metrics(scrollport)).scrollHeight)
    .toBeGreaterThan(first.scrollHeight);
  await nextFrames(page, 3);
  await expect(roots).toHaveCount(initialCount + 3);

  // Moving back up leaves the same page available.
  await scrollport.evaluate((element) => {
    element.scrollTop = 0;
  });
  await nextFrames(page, 3);
  await expect(roots).toHaveCount(initialCount + 3);

  await scrollToLastArchivedBot(page, scrollport);
});

test("scrolling to the end of every archived bot never reveals more threads, and Show more threads does", async ({
  page,
}) => {
  const { scrollport } = await openList(page, "?threads=1");
  const threads = page.getByTestId("task-panel-archived-thread-row");

  await page
    .getByRole("button", { name: "Show threads for Archived helper 000" })
    .first()
    .click();
  await expect(threads).toHaveCount(3);

  await scrollToLastArchivedBot(page, scrollport);
  await scrollport.evaluate((element) => {
    element.scrollTop = 0;
  });
  await expect(threads).toHaveCount(3);
  const more = page.getByRole("button", {
    name: "Show more threads for Archived helper 000",
  });
  await expect(more).toBeVisible();
  await nextFrames(page, 3);
  await expect(threads).toHaveCount(3);

  // From the keyboard, focus follows to the first newly revealed thread.
  await more.focus();
  await page.keyboard.press("Enter");
  await expect(threads).toHaveCount(6);
  await expect(
    page.getByTestId("epic-sidebar-more-task-panel-resize-thread-004"),
  ).toBeFocused();

  await more.press("Enter");
  await expect(threads).toHaveCount(8);
  await expect(
    page.getByTestId("epic-sidebar-more-task-panel-resize-thread-001"),
  ).toBeFocused();
  await expect(threads.nth(6)).toBeInViewport();
  await expect(more).toHaveCount(0);
});

test.describe("on a phone", () => {
  test.use({
    viewport: { width: 390, height: 700 },
    hasTouch: true,
    isMobile: true,
  });

  const BOTS = 30;
  const LAST_BOT = `task-panel-tabs-archived-bot-${String(BOTS - 1).padStart(3, "0")}`;

  // Keep the whole drag inside the drawer and check that Chromium actually
  // scrolled the list before issuing another gesture.
  async function touchScroll(
    page: Page,
    scrollport: Locator,
    direction: "down" | "up",
  ): Promise<void> {
    const box = await scrollport.boundingBox();
    if (box === null) throw new Error("the drawer's Bots list has no box");
    const x = box.x + box.width / 2;
    const from = box.y + box.height * (direction === "down" ? 0.8 : 0.2);
    const delta = box.height * (direction === "down" ? -0.6 : 0.6);
    const before = (await metrics(scrollport)).scrollTop;
    // Momentum from the previous swipe may have reached the top already.
    if (direction === "up" && before === 0) return;
    const cdp = await page.context().newCDPSession(page);
    try {
      await cdp.send("Input.dispatchTouchEvent", {
        type: "touchStart",
        touchPoints: [{ x, y: from }],
      });
      for (let step = 1; step <= 8; step++) {
        await cdp.send("Input.dispatchTouchEvent", {
          type: "touchMove",
          touchPoints: [{ x, y: from + (delta * step) / 8 }],
        });
      }
      await cdp.send("Input.dispatchTouchEvent", {
        type: "touchEnd",
        touchPoints: [],
      });
      await expect
        .poll(async () => {
          const { scrollTop } = await metrics(scrollport);
          return direction === "down" ? scrollTop > before : scrollTop < before;
        })
        .toBe(true);
    } finally {
      await cdp.detach();
    }
  }

  test("a finger scroll adds archived bots, and only a tap on Show more threads reveals more threads", async ({
    page,
  }) => {
    await page.goto(
      `${fixture("task-panel-tabs")}?drawer=1&view=bots&many=0&archivedBots=${String(BOTS)}&archivedThreads=8`,
    );
    await page.waitForFunction(() => window.__taskPanelProbe !== undefined);
    const scrollport = page.getByTestId("task-panel-view-bots");
    await expect(
      page
        .locator("[data-mobile-shell-touch-scope]")
        .getByTestId("task-panel-view-bots"),
    ).toBeVisible();
    const lastBot = page.locator(
      `[data-testid="task-panel-archived-bot-row"][data-chat-id="${LAST_BOT}"]`,
    );
    await expect(archivedRows(page).first()).toBeVisible();
    await expect
      .poll(async () => {
        const { scrollHeight, clientHeight } = await metrics(scrollport);
        return scrollHeight > clientHeight;
      })
      .toBe(true);
    await nextFrames(page, 3);
    await expect(lastBot).toHaveCount(0);

    const threads = page.getByTestId("task-panel-archived-thread-row");
    const toggle = page.getByRole("button", {
      name: "Show threads for Archived bot 000",
    });
    await expect(toggle).toBeVisible();
    await toggle.tap();
    await expect(threads).toHaveCount(3);
    const more = page.getByRole("button", {
      name: "Show more threads for Archived bot 000",
    });
    await expect(more).toBeVisible();
    const box = await scrollport.boundingBox();
    const moreBox = await more.boundingBox();
    if (box === null || moreBox === null)
      throw new Error("the list or Show more threads has no box");
    expect(moreBox.y).toBeGreaterThanOrEqual(box.y);
    expect(moreBox.y + moreBox.height).toBeLessThanOrEqual(box.y + box.height);

    const before = (await metrics(scrollport)).scrollHeight;
    for (
      let attempt = 0;
      attempt < 20 && (await lastBot.count()) === 0;
      attempt++
    ) {
      await touchScroll(page, scrollport, "down");
      await nextFrames(page, 3);
    }
    await expect(lastBot).toHaveCount(1);
    expect((await metrics(scrollport)).scrollHeight).toBeGreaterThan(before);

    for (
      let attempt = 0;
      attempt < 20 && (await metrics(scrollport)).scrollTop > 0;
      attempt++
    ) {
      await touchScroll(page, scrollport, "up");
      await nextFrames(page, 3);
    }
    await expect(more).toBeInViewport();
    await expect(threads).toHaveCount(3);
    await more.tap();
    await expect(threads).toHaveCount(6);
  });
});
