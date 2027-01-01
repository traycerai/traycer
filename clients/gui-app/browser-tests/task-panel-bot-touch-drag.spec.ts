// A finger on the Bots list of a phone. A press that moves at once is the
// list's scroll; a press held still opens the row's menu and lifts the row, and
// a move from there drags it. The input is Chrome's own, through CDP, because
// whether a touch becomes a scroll, a long press or a drag is decided by the
// real browser. The fixture page and its probe are the mouse spec's
// (`task-panel-bot-reorder.spec.ts`).
import {
  expect,
  test,
  type CDPSession,
  type Locator,
  type Page,
} from "@playwright/test";
import { centreOf, fixture, nextFrames } from "./support/fixtures.ts";

const EPIC_ID = "bot-reorder-task";
const BOT_A = "bot-reorder-a";
const BOT_B = "bot-reorder-b";
const THREAD_GRANDCHILD_ID = "bot-reorder-thread-grandchild";
/** The hold that opens a row's menu and lifts the row. */
const HOLD_MS = 700;

interface Point {
  readonly x: number;
  readonly y: number;
}

test.use({
  viewport: { width: 390, height: 740 },
  isMobile: true,
  hasTouch: true,
});

async function openList(page: Page): Promise<CDPSession> {
  await page.goto(`${fixture("task-panel-bot-reorder")}?served=0`);
  await page.waitForFunction(
    () => window.__taskPanelBotReorderProbe?.ready === true,
  );
  await page.evaluate(() =>
    window.__taskPanelBotReorderProbe?.pushServedOrder([], "1"),
  );
  await expect(botRow(page, BOT_B)).toBeVisible();
  await expect(threadRow(page)).toBeVisible();
  await nextFrames(page, 2);
  return page.context().newCDPSession(page);
}

function botRow(page: Page, id: string): Locator {
  return page.locator(
    `[data-testid="task-panel-bot-row"][data-chat-id="${id}"]`,
  );
}

function threadRow(page: Page): Locator {
  return page
    .getByTestId("task-panel-thread-row")
    .filter({ hasText: "Alpha thread" });
}

function grandchildThreadRow(page: Page): Locator {
  return page.locator(
    `[data-testid="task-panel-thread-row"][data-sidebar-node-id="${THREAD_GRANDCHILD_ID}"]`,
  );
}

async function press(cdp: CDPSession, at: Point): Promise<void> {
  await cdp.send("Input.dispatchTouchEvent", {
    type: "touchStart",
    touchPoints: [{ x: at.x, y: at.y, id: 1 }],
  });
}

async function slide(cdp: CDPSession, from: Point, to: Point): Promise<void> {
  const steps = 6;
  for (let step = 1; step <= steps; step += 1) {
    await cdp.send("Input.dispatchTouchEvent", {
      type: "touchMove",
      touchPoints: [
        {
          x: from.x + ((to.x - from.x) * step) / steps,
          y: from.y + ((to.y - from.y) * step) / steps,
          id: 1,
        },
      ],
    });
  }
}

async function lift(cdp: CDPSession): Promise<void> {
  await cdp.send("Input.dispatchTouchEvent", {
    type: "touchEnd",
    touchPoints: [],
  });
}

/** Holds a finger on the row until its menu is up and the row has lifted. */
async function hold(page: Page, cdp: CDPSession, row: Locator): Promise<Point> {
  const at = await centreOf(row);
  await press(cdp, at);
  await expect(page.getByRole("menu")).toBeVisible();
  await expect(row).toHaveClass(/opacity-60/);
  return at;
}

function moves(page: Page): Promise<readonly unknown[]> {
  return page.evaluate(() => window.__taskPanelBotReorderProbe?.moves() ?? []);
}

function savedOrders(
  page: Page,
): Promise<ReadonlyArray<ReadonlyArray<string>>> {
  return page.evaluate(() =>
    (window.__taskPanelBotReorderProbe?.saves() ?? []).map(
      (save) => save.entries,
    ),
  );
}

test("a swipe that moves at once neither drags the row nor opens its menu", async ({
  page,
}) => {
  const cdp = await openList(page);
  const row = threadRow(page);
  const at = await centreOf(row);
  await page.clock.install();

  await press(cdp, at);
  await slide(cdp, at, { x: at.x, y: at.y - 60 });
  // The finger stays down past the hold, which is the claim: it moved first.
  await page.clock.fastForward(HOLD_MS + 200);

  await expect(page.getByRole("menu")).toHaveCount(0);
  await expect(row).not.toHaveClass(/opacity-60/);
  await lift(cdp);
  expect(await moves(page)).toEqual([]);
});

test("a nested thread held, then dragged onto its own bot, moves there", async ({
  page,
}) => {
  const cdp = await openList(page);
  const from = await hold(page, cdp, grandchildThreadRow(page));

  await slide(cdp, from, await centreOf(botRow(page, BOT_A)));

  await expect(page.getByRole("menu")).toHaveCount(0);
  await expect(page.getByTestId("thread-parent-highlight")).toBeVisible();
  await lift(cdp);
  await expect
    .poll(() => moves(page))
    .toEqual([
      {
        epicId: EPIC_ID,
        chatId: THREAD_GRANDCHILD_ID,
        newParentId: BOT_A,
        threadAction: "move",
      },
    ]);
});

test("a thread held, then dragged onto another bot, stays where it is", async ({
  page,
}) => {
  const cdp = await openList(page);
  const from = await hold(page, cdp, threadRow(page));

  await slide(cdp, from, await centreOf(botRow(page, BOT_B)));
  await nextFrames(page, 2);

  await expect(page.getByTestId("thread-parent-highlight")).toHaveCount(0);
  await lift(cdp);
  await expect(threadRow(page)).not.toHaveClass(/opacity-60/);
  expect(await moves(page)).toEqual([]);
});

test("a thread held and let go without moving keeps its menu and moves nothing", async ({
  page,
}) => {
  const cdp = await openList(page);
  await hold(page, cdp, threadRow(page));

  await lift(cdp);

  await expect(threadRow(page)).not.toHaveClass(/opacity-60/);
  await expect(page.getByRole("menu")).toBeVisible();
  expect(await moves(page)).toEqual([]);
  expect(await savedOrders(page)).toEqual([]);
});

test("a second finger during the hold cannot move a stationary bot", async ({
  page,
}) => {
  const cdp = await openList(page);
  const bravo = botRow(page, BOT_B);
  const alpha = botRow(page, BOT_A);
  const first = await centreOf(bravo);
  const second = await centreOf(alpha);
  await press(cdp, first);
  await cdp.send("Input.dispatchTouchEvent", {
    type: "touchStart",
    touchPoints: [
      { ...first, id: 1 },
      { ...second, id: 2 },
    ],
  });
  const row = page.getByTestId("task-panel-bot-lift");
  await expect(row).toBeVisible();
  expect(await centreOf(row)).toEqual(first);
  await cdp.send("Input.dispatchTouchEvent", {
    type: "touchEnd",
    touchPoints: [{ ...first, id: 1 }],
  });
  await expect(row).toHaveCount(0);
  await lift(cdp);
  expect(await savedOrders(page)).toEqual([]);
  expect(await centreOf(bravo)).toEqual(first);
  expect(await centreOf(alpha)).toEqual(second);
});

test("the bot lifts at the latest finger position after a small drift during the hold", async ({
  page,
}) => {
  const cdp = await openList(page);
  const from = await centreOf(botRow(page, BOT_B));
  await press(cdp, from);
  // A small drift stays inside the hold tolerance. The row must lift at
  // the finger's latest position before it makes another move.
  const held = { x: from.x, y: from.y + 6 };
  await cdp.send("Input.dispatchTouchEvent", {
    type: "touchMove",
    touchPoints: [{ ...held, id: 1 }],
  });
  const row = page.getByTestId("task-panel-bot-lift");
  await expect(row).toBeVisible();
  expect((await centreOf(row)).y).toBe(held.y);
  await lift(cdp);
  await expect(row).toHaveCount(0);
  expect(await savedOrders(page)).toEqual([]);
});

test("a bot held, then dragged above another, saves the new order", async ({
  page,
}) => {
  const cdp = await openList(page);
  const from = await centreOf(botRow(page, BOT_B));
  await press(cdp, from);
  await expect(page.getByRole("menu")).toBeVisible();
  await expect(page.getByTestId("task-panel-bot-lift")).toBeVisible();
  // Sample each paint, including the one where the hold menu closes.
  const frames = await page.evaluateHandle(() => {
    let count = 0;
    let lostLift = false;
    let showedChip = false;
    let request = 0;
    function sample() {
      const chip = document.querySelector(
        '[data-testid="drag-overlay-marker"]',
      );
      const row = document.querySelector('[data-testid="task-panel-bot-lift"]');
      showedChip ||=
        chip !== null && getComputedStyle(chip).visibility === "visible";
      lostLift ||= !row?.checkVisibility();
      count++;
      request = requestAnimationFrame(sample);
    }
    request = requestAnimationFrame(sample);
    return () => {
      cancelAnimationFrame(request);
      return { count, lostLift, showedChip };
    };
  });
  const first = { x: from.x + 14, y: from.y + 9 };
  await cdp.send("Input.dispatchTouchEvent", {
    type: "touchMove",
    touchPoints: [{ ...first, id: 1 }],
  });
  await expect(page.getByRole("menu")).toHaveCount(0);
  const target = await botRow(page, BOT_A).boundingBox();
  if (target === null) throw new Error("target bot row has no layout box");

  await slide(cdp, first, {
    x: target.x + target.width / 2,
    y: target.y + 2,
  });

  await expect(page.getByTestId("task-panel-bot-order-slot")).toBeVisible();
  const samples = await frames.evaluate((stop) => stop());
  await frames.dispose();
  expect(samples.count).toBeGreaterThan(1);
  expect(samples.showedChip).toBe(false);
  expect(samples.lostLift).toBe(false);
  await lift(cdp);
  await expect.poll(() => savedOrders(page)).toHaveLength(1);
  const [entries] = await savedOrders(page);
  expect(
    entries.filter(
      (entry) => entry === `me:${BOT_A}` || entry === `me:${BOT_B}`,
    ),
  ).toEqual([`me:${BOT_B}`, `me:${BOT_A}`]);
});
