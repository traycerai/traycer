import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import {
  expect,
  test,
  type Locator,
  type Page,
  type TestInfo,
} from "@playwright/test";
import { centreOf, fixture, nextFrames } from "./support/fixtures.ts";
import { layoutEditorUse, sharedPage } from "./support/layout-editor/pages.ts";

const EPIC_ID = "bot-reorder-task";
const BOT_A = "bot-reorder-a";
const BOT_B = "bot-reorder-b";
const BOT_C = "bot-reorder-c";
const THREAD_GRANDCHILD_ID = "bot-reorder-thread-grandchild";
const TEAM_BOT = "bot-reorder-team";
const BOT_B_NAME = "Bravo builder";
const BOT_C_NAME = "Charlie builder";
const TEAM_NAME = "Teammate builder";
const TEAM_ROW_KEY = `teammate:cloud:${EPIC_ID}:teammate-user:${TEAM_BOT}`;
const SHOTS_DIR = process.env.TASK_PANEL_BOT_REORDER_SHOTS_DIR;

interface SaveRecord {
  readonly taskId: string;
  readonly version: string;
  readonly entries: ReadonlyArray<string>;
}

interface PanelProbe {
  readonly ready: true;
  readonly moves: () => readonly unknown[];
  readonly saves: () => ReadonlyArray<SaveRecord>;
  readonly pushServedOrder: (
    entries: ReadonlyArray<string>,
    version: string,
  ) => void;
  readonly setPending: (
    status:
      "queued" | "delivering" | "retrying" | "authentication-required" | null,
  ) => void;
  readonly setOutcome: (outcome: "saved" | "hold") => void;
  readonly finish: () => void;
  readonly setTwoLists: (visible: boolean) => void;
  readonly setShowWorkers: (show: boolean) => void;
  readonly setVirtualWorkers: (count: number) => void;
  readonly setPendingMove: (chatId: string, pendingMove: boolean) => void;
  readonly setEditsContext: (enabled: boolean) => void;
  readonly bumpUnrelated: () => void;
  readonly startRenderMeasure: () => void;
  readonly sampleRenderCount: () => void;
  readonly renderSamples: () => ReadonlyArray<ReadonlyArray<number>>;
  readonly mentions: () => ReadonlyArray<string>;
  readonly reset: () => void;
}

declare global {
  interface Window {
    __taskPanelBotReorderProbe?: PanelProbe;
  }
}

test.use(layoutEditorUse());

const getPage = sharedPage({
  path: `${fixture("task-panel-bot-reorder")}?served=0`,
  ready: "window.__taskPanelBotReorderProbe?.ready === true",
  errorsGlobal: null,
});

test.beforeEach(async () => {
  const page = getPage();
  await page.mouse.up();
  await page.evaluate(() => window.__taskPanelBotReorderProbe?.reset());
  await expect
    .poll(() =>
      page.evaluate(() => getComputedStyle(document.documentElement).fontSize),
    )
    .toBe("16px");
  await expect(botRow(page, BOT_A)).toBeVisible();
  await expect(botRow(page, BOT_B)).toBeVisible();
  await expect(botRow(page, BOT_C)).toBeVisible();
  await expect(threadRow(page)).toBeVisible();
  await expect(teammateRow(page)).toBeVisible();
  await nextFrames(page, 2);
});

function botRow(page: Page, id: string): Locator {
  return list(page)
    .first()
    .locator(`[data-testid="task-panel-bot-row"][data-chat-id="${id}"]`);
}

function threadRow(page: Page): Locator {
  return list(page)
    .first()
    .getByTestId("task-panel-thread-row")
    .filter({ hasText: "Alpha thread" });
}

function grandchildThreadRow(page: Page): Locator {
  return list(page)
    .first()
    .locator(
      `[data-testid="task-panel-thread-row"][data-sidebar-node-id="${THREAD_GRANDCHILD_ID}"]`,
    );
}

function teammateRow(page: Page): Locator {
  return list(page).first().getByTestId("task-panel-teammate-bot-row");
}

function workerRow(page: Page, chatId: string): Locator {
  return list(page)
    .first()
    .locator(`[data-testid="task-panel-worker-row"][data-chat-id="${chatId}"]`);
}

function botsScrollport(page: Page): Locator {
  return list(page).first().locator("..");
}

function list(page: Page): Locator {
  return page.getByTestId("task-panel-bots");
}

function slot(page: Page, id: string): Locator {
  return slotInList(page, 0, `bot:${id}`);
}

function slotInList(page: Page, listIndex: number, rowKey: string): Locator {
  return list(page)
    .nth(listIndex)
    .locator(
      `[data-row-key="${rowKey}"] [data-testid="task-panel-bot-order-slot"]`,
    );
}

function liftedRow(page: Page): Locator {
  return list(page).first().getByTestId("task-panel-bot-lift");
}

function rowShell(page: Page, id: string): Locator {
  return list(page).first().locator(`[data-row-key="bot:${id}"]`);
}

function overlay(page: Page): Locator {
  return page.getByTestId("drag-overlay-marker");
}

function saves(page: Page): Promise<ReadonlyArray<SaveRecord>> {
  return page.evaluate(() => window.__taskPanelBotReorderProbe?.saves() ?? []);
}

async function picture(
  page: Page,
  info: TestInfo,
  name: string,
): Promise<void> {
  const area = await page
    .getByRole("region", { name: "Bots area" })
    .boundingBox();
  if (area === null) throw new Error("Bots area has no layout box");
  const shot = await page.screenshot({ clip: area });
  await info.attach(name, { body: shot, contentType: "image/png" });
  if (SHOTS_DIR !== undefined) {
    await mkdir(SHOTS_DIR, { recursive: true });
    await writeFile(path.join(SHOTS_DIR, `${name}.png`), shot);
  }
}

async function prepareWorkerReorder(page: Page, count: number): Promise<void> {
  await page.evaluate(() => window.__taskPanelBotReorderProbe?.reset());
  await expect(botRow(page, BOT_B)).toBeVisible();
  await serveDefaultOrder(page);
  await page.evaluate((workerCount) => {
    window.__taskPanelBotReorderProbe?.setVirtualWorkers(workerCount);
    window.__taskPanelBotReorderProbe?.setShowWorkers(true);
  }, count);
}

async function serveDefaultOrder(page: Page): Promise<void> {
  await page.evaluate(() =>
    window.__taskPanelBotReorderProbe?.pushServedOrder([], "1"),
  );
  await nextFrames(page, 2);
}

async function startDrag(
  page: Page,
  source: Locator,
  title: string,
): Promise<{ readonly x: number; readonly y: number }> {
  const start = await centreOf(source);
  await page.mouse.move(start.x, start.y);
  await page.mouse.down();
  await page.mouse.move(start.x + 16, start.y + 6, { steps: 4 });
  await expect(
    liftedRow(page)
      .or(overlay(page).filter({ visible: true }))
      .first(),
  ).toBeVisible();
  if (await liftedRow(page).isVisible()) {
    await expect(liftedRow(page)).toBeVisible();
    await expect(overlay(page)).toBeAttached();
    await expect(overlay(page)).toHaveCSS("visibility", "hidden");
  } else {
    await expect(overlay(page)).toContainText(title);
  }
  return start;
}

async function pointAtTop(
  row: Locator,
): Promise<{ readonly x: number; readonly y: number }> {
  const box = await row.boundingBox();
  if (box === null) throw new Error("target bot row has no layout box");
  return { x: Math.round(box.x + box.width / 2), y: Math.round(box.y + 2) };
}

async function pointAtBottom(
  row: Locator,
): Promise<{ readonly x: number; readonly y: number }> {
  const box = await row.boundingBox();
  if (box === null) throw new Error("target row has no layout box");
  return {
    x: Math.round(box.x + box.width / 2),
    y: Math.round(box.y + box.height - 2),
  };
}

async function orderRowIds(page: Page): Promise<ReadonlyArray<string>> {
  return page.evaluate(() => {
    const rows = document.querySelectorAll<HTMLElement>(
      '[data-testid="task-panel-bot-row"], [data-testid="task-panel-teammate-bot-row"]',
    );
    return [...rows].map(
      (row) =>
        row.getAttribute("data-chat-id") ??
        row
          .querySelector<HTMLElement>('[data-testid^="bot-mascot-"]')
          ?.dataset.testid?.replace("bot-mascot-", "") ??
        "",
    );
  });
}

async function rowKeysInOrder(page: Page): Promise<ReadonlyArray<string>> {
  return list(page)
    .first()
    .locator("[data-row-key]")
    .evaluateAll((rows) =>
      rows.map((row) => row.getAttribute("data-row-key") ?? ""),
    );
}

test("activates the full row at the grabbed point and leaves a slot as neighbours slide", async () => {
  const page = getPage();
  await serveDefaultOrder(page);
  const source = botRow(page, BOT_B);
  const before = await source.boundingBox();
  if (before === null) throw new Error("source row has no layout box");
  const start = await centreOf(source);
  await page.mouse.move(start.x, start.y);
  await page.mouse.down();
  const firstFrame = page.waitForFunction(() => {
    const chip = document.querySelector('[data-testid="drag-overlay-marker"]');
    const lift = document.querySelector('[data-testid="task-panel-bot-lift"]');
    if (!chip && !lift) return false;
    return {
      lifted: lift?.checkVisibility() ?? false,
      chip: chip !== null && getComputedStyle(chip).visibility === "visible",
    };
  });
  await page.mouse.move(start.x + 16, start.y + 6);
  expect(await (await firstFrame).jsonValue()).toEqual({
    lifted: true,
    chip: false,
  });
  const lifted = await liftedRow(page).boundingBox();
  if (lifted === null) throw new Error("lifted row has no layout box");
  expect(lifted.x).toBeCloseTo(before.x, 0);
  expect(lifted.width).toBeCloseTo(before.width, 0);
  expect(lifted.y + lifted.height / 2).toBeCloseTo(start.y + 6, 0);

  const homeKeys = await rowKeysInOrder(page);
  const target = await pointAtTop(botRow(page, BOT_A));
  await page.mouse.move(target.x, target.y, { steps: 1 });
  await expect(slot(page, BOT_B)).toBeVisible();
  await expect(slot(page, BOT_A)).toHaveCount(0);
  expect(await rowKeysInOrder(page)).toEqual(homeKeys);
  expect(
    await rowShell(page, BOT_A).evaluate(
      (element) => getComputedStyle(element).transitionProperty,
    ),
  ).toContain("transform");
  await page.keyboard.press("Escape");
});

test("one pointer move positions the lifted row before the next frame", async () => {
  const page = getPage();
  await serveDefaultOrder(page);
  const start = await startDrag(page, botRow(page, BOT_B), BOT_B_NAME);
  const lift = liftedRow(page);
  const before = await centreOf(lift);
  const reading = await lift.evaluateHandle((row) => ({
    frame: new Promise<number>((resolve) => {
      document.addEventListener(
        "pointermove",
        () => {
          requestAnimationFrame(() => {
            const box = row.getBoundingClientRect();
            resolve(Math.round(box.y + box.height / 2));
          });
        },
        { once: true, capture: true },
      );
    }),
  }));
  await page.mouse.move(start.x, before.y - 14);
  const y = await reading.evaluate((value) => value.frame);
  await reading.dispose();
  await page.keyboard.press("Escape");
  expect(y).toBe(before.y - 14);
});

test("leaving the list shows the chip, and returning restores the lifted row", async () => {
  const page = getPage();
  await serveDefaultOrder(page);
  await startDrag(page, botRow(page, BOT_B), BOT_B_NAME);
  const area = await page
    .getByRole("region", { name: "Bots area" })
    .boundingBox();
  if (area === null) throw new Error("Bots area has no layout box");
  await page.mouse.move(area.x - 24, area.y + 36, { steps: 2 });
  await expect(overlay(page)).toBeVisible();
  await expect(botRow(page, BOT_B)).toHaveCSS("opacity", "0.6");
  await expect(liftedRow(page)).toHaveCount(0);
  await page.mouse.move(area.x + 40, area.y + 100, { steps: 2 });
  await expect(liftedRow(page)).toBeVisible();
  await expect(overlay(page)).toHaveCSS("visibility", "hidden");
  await expect(slot(page, BOT_B)).toBeVisible();
  await page.keyboard.press("Escape");
});

test("a stationary lift follows a change to the height of the preceding block", async () => {
  const page = getPage();
  await serveDefaultOrder(page);
  const source = botRow(page, BOT_B);
  await startDrag(page, source, BOT_B_NAME);
  await expect(liftedRow(page)).toBeVisible();
  const lifted = await centreOf(liftedRow(page));
  const before = await centreOf(slot(page, BOT_B));
  const above = botRow(page, BOT_A);
  await above.evaluate((row) => {
    row.style.paddingBottom = "32px";
  });
  try {
    await expect
      .poll(async () => (await centreOf(slot(page, BOT_B))).y)
      .toBeGreaterThan(before.y + 15);
    expect((await centreOf(liftedRow(page))).y).toBeCloseTo(lifted.y, 0);
  } finally {
    await page.keyboard.press("Escape");
    await above.evaluate((row) => {
      row.style.removeProperty("padding-bottom");
    });
  }
});

async function expandWorkers(page: Page) {
  await prepareWorkerReorder(page, 101);
  const showWorkers = page.getByRole("button", {
    name: "Show workers of Bravo builder",
  });
  await expect(showWorkers).toBeVisible();
  await expect(workerRow(page, "bot-reorder-worker-100")).toHaveCount(0);
  await showWorkers.click();
  const scrollport = botsScrollport(page);
  await scrollport.evaluate((element) => {
    element.scrollTop = element.scrollHeight;
  });
  const firstMore = page.getByRole("button", { name: "Show 50 more" });
  await firstMore.scrollIntoViewIfNeeded();
  await firstMore.click();

  await expect
    .poll(() => scrollport.evaluate((el) => el.scrollHeight / el.clientHeight))
    .toBeGreaterThan(2);
  return scrollport;
}

test("releases during a neighbour slide in a scrolled list without jumping", async () => {
  const page = getPage();
  await prepareWorkerReorder(page, 3);
  await expect(workerRow(page, "bot-reorder-worker-100")).toBeVisible();
  const scroller = botsScrollport(page);
  await scroller.evaluate((element) => {
    if (!(element instanceof HTMLElement)) throw new Error("Missing scroller");
    element.style.maxHeight = "360px";
    element.scrollTop = 40;
  });
  try {
    const source = botRow(page, BOT_B);
    await startDrag(page, source, BOT_B_NAME);
    const before = await scroller.evaluate((element) => element.scrollTop);
    expect(before).toBeGreaterThan(0);
    const neighbour = rowShell(page, BOT_A);
    const start = await centreOf(neighbour);
    // Alpha is the first visible anchor. Stop its slide in the browser so
    // neither a slow test runner nor a fast one can miss the moving box.
    await neighbour.evaluate((row) => {
      row.addEventListener("transitionrun", function pause(event) {
        if (
          !(event instanceof TransitionEvent) ||
          event.target !== row ||
          event.propertyName !== "transform"
        )
          return;
        row.removeEventListener("transitionrun", pause);
        for (const animation of row.getAnimations()) {
          if (
            animation instanceof CSSTransition &&
            animation.transitionProperty === "transform"
          ) {
            animation.pause();
            animation.currentTime =
              Number(animation.effect?.getComputedTiming().activeDuration) / 2;
          }
        }
      });
    });
    const target = await centreOf(
      list(page).first().locator('[data-row-key="thread:bot-reorder-thread"]'),
    );
    await page.mouse.move(target.x, target.y);
    await expect
      .poll(() =>
        neighbour.evaluate((row) =>
          row
            .getAnimations()
            .some(
              (animation) =>
                animation instanceof CSSTransition &&
                animation.transitionProperty === "transform" &&
                animation.playState === "paused",
            ),
        ),
      )
      .toBe(true);
    const destination = await centreOf(slot(page, BOT_B));
    expect((await centreOf(neighbour)).y).toBeGreaterThan(start.y);
    await page.mouse.up();
    await expect.poll(() => saves(page)).toHaveLength(1);
    expect((await saves(page))[0].entries[0]).toBe("me:" + BOT_B);
    expect(await scroller.evaluate((element) => element.scrollTop)).toBe(
      before,
    );
    expect((await centreOf(source)).y).toBeCloseTo(destination.y, 0);
  } finally {
    await scroller.evaluate((element) => {
      if (element instanceof HTMLElement)
        element.style.removeProperty("max-height");
    });
  }
});

test("releases during auto-scroll at the last painted slot", async () => {
  const page = getPage();
  await serveDefaultOrder(page);
  const scroller = botsScrollport(page);
  const bottom = await pointAtBottom(botRow(page, BOT_C));
  const edge = bottom.y - 5;
  const source = botRow(page, BOT_B);
  await startDrag(page, source, BOT_B_NAME);
  await scroller.evaluate((el, y) => {
    if (!(el instanceof HTMLElement)) throw new Error("Missing scroller");
    el.style.maxHeight = String(y - el.getBoundingClientRect().top) + "px";
  }, edge);
  try {
    const sample = await slot(page, BOT_B).evaluateHandle((hole) => {
      const viewport = hole.closest("section");
      if (!viewport) throw new Error("Missing scroller");
      let painted = 0;
      let request = 0;
      const sampleFrame = () => {
        painted = hole.getBoundingClientRect().top + viewport.scrollTop;
        request = requestAnimationFrame(sampleFrame);
      };
      request = requestAnimationFrame(sampleFrame);
      window.addEventListener(
        "pointerup",
        () => {
          cancelAnimationFrame(request);
          // Deliver the final scroll tick between the last paint and the
          // sensor's release handler, even on a fast compositor.
          viewport.scrollTop += 50;
        },
        { once: true, capture: true },
      );
      return () => painted;
    });
    await page.mouse.move(bottom.x, edge - 4);
    await page.waitForFunction(() => {
      const list = document.querySelector('[data-testid="task-panel-bots"]');
      const source = list?.querySelector<HTMLElement>(
        '[data-row-key="bot:bot-reorder-b"]',
      );
      return (
        (list?.parentElement?.scrollTop ?? 0) > 0 &&
        Boolean(source?.style.transform)
      );
    });
    await page.mouse.up();
    const painted = await sample.evaluate((read) => read());
    await sample.dispose();
    await expect.poll(() => saves(page)).toHaveLength(1);
    const landed = await rowShell(page, BOT_B).evaluate(
      (row) =>
        row.getBoundingClientRect().top +
        (row.closest("section")?.scrollTop ?? 0),
    );
    expect(landed).toBeCloseTo(painted, 0);
  } finally {
    await scroller.evaluate((el) => {
      if (el instanceof HTMLElement) el.style.removeProperty("max-height");
    });
  }
});

test("keeps the lifted row and its shifted thread visible after a virtual jump past overscan", async () => {
  const page = getPage();
  const scroller = await expandWorkers(page);
  // Focus can pin the next row too. Check a deeper, unpinned descendant.
  const shiftedChild = list(page)
    .first()
    .locator(`[data-row-key="thread:${THREAD_GRANDCHILD_ID}"]`);
  await expect(shiftedChild).toHaveCount(0);
  await scroller.evaluate((el) => {
    el.scrollTop = 0;
  });
  await expect(botRow(page, BOT_A)).toBeInViewport();
  await startDrag(page, botRow(page, BOT_A), "Alpha builder");
  const box = await scroller.boundingBox();
  if (box === null) throw new Error("Bots scroller has no layout box");
  await scroller.evaluate((element) => {
    element.scrollTop = element.scrollHeight;
  });
  await expect(teammateRow(page)).toBeAttached();
  await expect
    .poll(() => scroller.evaluate((el) => el.scrollTop))
    .toBeGreaterThan(box.height);
  await page.mouse.move(box.x + box.width / 2, box.y + box.height - 8);
  await expect(liftedRow(page)).toBeInViewport();
  const destination = slot(page, BOT_A);
  await expect(destination).toBeInViewport();
  await expect(shiftedChild).toBeInViewport();
  expect((await centreOf(shiftedChild)).y).toBeGreaterThan(
    (await centreOf(destination)).y,
  );
  await page.keyboard.press("Escape");
});

test("reduced motion removes neighbour slide transitions", async () => {
  const page = getPage();
  await serveDefaultOrder(page);
  await page.emulateMedia({ reducedMotion: "reduce" });
  try {
    await startDrag(page, botRow(page, BOT_B), BOT_B_NAME);
    const target = await pointAtTop(botRow(page, BOT_A));
    await page.mouse.move(target.x, target.y);
    await expect(slot(page, BOT_B)).toBeVisible();
    expect(
      await rowShell(page, BOT_A).evaluate((element) =>
        Number.parseFloat(getComputedStyle(element).transitionDuration),
      ),
    ).toBeLessThan(0.001);
  } finally {
    await page.keyboard.press("Escape");
    await page.emulateMedia({ reducedMotion: null });
  }
});

test("reorders an own bot through the gap and announces its place", async () => {
  const page = getPage();
  const info = test.info();
  await picture(page, info, "before");
  await serveDefaultOrder(page);
  await page.evaluate(() =>
    window.__taskPanelBotReorderProbe?.setOutcome("hold"),
  );
  const beforeIds = await orderRowIds(page);
  expect(beforeIds).toEqual([BOT_A, BOT_B, BOT_C, TEAM_BOT]);
  await startDrag(page, botRow(page, BOT_B), BOT_B_NAME);
  await picture(page, info, "drag-1-start");
  const target = await pointAtTop(botRow(page, BOT_A));
  await page.mouse.move(target.x, target.y, { steps: 10 });
  await expect(slot(page, BOT_B)).toBeVisible();
  await picture(page, info, "drag-2-slot");
  await page.mouse.up();
  await expect.poll(() => saves(page)).toHaveLength(1);
  const held = (await saves(page))[0];
  expect(held).toEqual({
    taskId: EPIC_ID,
    version: "1",
    entries: expect.any(Array),
  });
  expect(held.entries.indexOf(`me:${BOT_B}`)).toBeLessThan(
    held.entries.indexOf(`me:${BOT_A}`),
  );
  await expect
    .poll(() => orderRowIds(page))
    .toEqual([BOT_B, BOT_A, BOT_C, TEAM_BOT]);
  await picture(page, info, "drag-3-dropped");
  await page.evaluate(() => window.__taskPanelBotReorderProbe?.finish());
  await expect
    .poll(() => orderRowIds(page))
    .toEqual([BOT_B, BOT_A, BOT_C, TEAM_BOT]);
  await expect(list(page).locator("..").getByRole("status")).toContainText(
    `Moved ${BOT_B_NAME} to 1 of 4`,
  );
  await picture(page, info, "drag-4-saved");
});

test("a bot dropped over worker rows lands in the corresponding bot gap", async () => {
  const page = getPage();
  await prepareWorkerReorder(page, 3);
  const hideWorkers = page.getByRole("button", {
    name: "Hide workers of Bravo builder",
  });
  await expect(hideWorkers).toBeVisible();
  const firstWorker = workerRow(page, "bot-reorder-worker-100");
  await expect(firstWorker).toBeVisible();
  await startDrag(page, botRow(page, BOT_A), "Alpha builder");
  const workerTarget = await centreOf(firstWorker);
  await page.mouse.move(workerTarget.x, workerTarget.y, { steps: 10 });
  await expect(slot(page, BOT_A)).toBeVisible();
  await page.mouse.up();
  await expect.poll(() => saves(page)).toHaveLength(1);
  const saved = (await saves(page))[0];
  expect(saved.entries.indexOf(`me:${BOT_B}`)).toBeLessThan(
    saved.entries.indexOf(`me:${BOT_A}`),
  );
  await expect
    .poll(() => orderRowIds(page))
    .toEqual([BOT_B, BOT_A, BOT_C, TEAM_BOT]);
});

test("drops on a depth-three thread and replays the saved bot block order", async () => {
  const page = getPage();
  await serveDefaultOrder(page);
  expect(await orderRowIds(page)).toEqual([BOT_A, BOT_B, BOT_C, TEAM_BOT]);
  expect(await rowKeysInOrder(page)).toEqual([
    `bot:${BOT_A}`,
    "thread:bot-reorder-thread",
    "thread:bot-reorder-thread-child",
    `thread:${THREAD_GRANDCHILD_ID}`,
    `bot:${BOT_B}`,
    `bot:${BOT_C}`,
    TEAM_ROW_KEY,
  ]);

  await startDrag(page, botRow(page, BOT_C), BOT_C_NAME);
  const target = await pointAtBottom(grandchildThreadRow(page));
  await page.mouse.move(target.x, target.y, { steps: 10 });
  const dropSlot = slot(page, BOT_C);
  await expect(dropSlot).toBeVisible();
  await page.mouse.up();
  await expect.poll(() => saves(page)).toHaveLength(1);
  const saved = (await saves(page))[0];
  expect(saved.entries.indexOf(`me:${BOT_C}`)).toBeLessThan(
    saved.entries.indexOf(`me:${BOT_B}`),
  );
  await expect
    .poll(() => rowKeysInOrder(page))
    .toEqual([
      `bot:${BOT_A}`,
      "thread:bot-reorder-thread",
      "thread:bot-reorder-thread-child",
      `thread:${THREAD_GRANDCHILD_ID}`,
      `bot:${BOT_C}`,
      `bot:${BOT_B}`,
      TEAM_ROW_KEY,
    ]);

  await page.evaluate(
    (entries) =>
      window.__taskPanelBotReorderProbe?.pushServedOrder(entries, "2"),
    saved.entries,
  );
  await nextFrames(page, 2);
  expect(await rowKeysInOrder(page)).toEqual([
    `bot:${BOT_A}`,
    "thread:bot-reorder-thread",
    "thread:bot-reorder-thread-child",
    `thread:${THREAD_GRANDCHILD_ID}`,
    `bot:${BOT_C}`,
    `bot:${BOT_B}`,
    TEAM_ROW_KEY,
  ]);
});

test("moves a teammate bot to the top using its t key", async () => {
  const page = getPage();
  await serveDefaultOrder(page);
  await page.evaluate(() =>
    window.__taskPanelBotReorderProbe?.setOutcome("saved"),
  );
  await startDrag(page, teammateRow(page), TEAM_NAME);
  const target = await pointAtTop(botRow(page, BOT_A));
  await page.mouse.move(target.x, target.y, { steps: 10 });
  await expect(slotInList(page, 0, TEAM_ROW_KEY)).toBeVisible();
  await page.mouse.up();
  await expect.poll(() => saves(page)).toHaveLength(1);
  expect((await saves(page))[0].entries[0]).toBe(`t:${TEAM_BOT}`);
  await expect
    .poll(() => orderRowIds(page))
    .toEqual([TEAM_BOT, BOT_A, BOT_B, BOT_C]);
  await picture(page, test.info(), "after");
});

test("keeps the held order when Bots search replaces and restores the list", async () => {
  const page = getPage();
  await serveDefaultOrder(page);
  await page.evaluate(() =>
    window.__taskPanelBotReorderProbe?.setOutcome("hold"),
  );
  await startDrag(page, botRow(page, BOT_B), BOT_B_NAME);
  const target = await pointAtTop(botRow(page, BOT_A));
  await page.mouse.move(target.x, target.y, { steps: 10 });
  await expect(slot(page, BOT_B)).toBeVisible();
  await page.mouse.up();
  await expect.poll(() => saves(page)).toHaveLength(1);
  const reordered = [BOT_B, BOT_A, BOT_C, TEAM_BOT];
  await expect.poll(() => orderRowIds(page)).toEqual(reordered);

  // dnd-kit clears every text selection until 50 ms after a drop, and the
  // caret with it, so text typed before then can be lost. A timer as long, set
  // after the drop, ends after dnd-kit's own.
  await page.evaluate(
    () =>
      new Promise<void>((resolve) => {
        setTimeout(resolve, 50);
      }),
  );
  const search = page.getByRole("textbox", {
    name: "Search this task's bots and messages",
  });
  await search.fill("Bravo builder");
  await expect(
    page.getByTestId("task-panel-bots-search-results"),
  ).toBeVisible();
  await search.fill("");
  await expect.poll(() => orderRowIds(page)).toEqual(reordered);
  await page.evaluate(() => window.__taskPanelBotReorderProbe?.finish());
});

test("cancels a lifted row on Escape without saving", async () => {
  const page = getPage();
  await serveDefaultOrder(page);
  const before = await orderRowIds(page);
  await startDrag(page, botRow(page, BOT_B), BOT_B_NAME);
  const target = await pointAtTop(botRow(page, BOT_A));
  await page.mouse.move(target.x, target.y, { steps: 10 });
  await expect(slot(page, BOT_B)).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(slot(page, BOT_B)).toHaveCount(0);
  expect(await saves(page)).toEqual([]);
  expect(await orderRowIds(page)).toEqual(before);
  await expect(list(page).locator("..").getByRole("status")).toContainText(
    "Reorder cancelled",
  );
});

test("refuses a thread over its own descendant and over another bot", async () => {
  const page = getPage();
  await serveDefaultOrder(page);
  await startDrag(page, threadRow(page), "Alpha thread");
  const highlight = list(page).getByTestId("thread-parent-highlight");
  const child = await centreOf(grandchildThreadRow(page));
  await page.mouse.move(child.x, child.y, { steps: 8 });
  await nextFrames(page, 2);
  await expect(highlight).toHaveCount(0);
  const bot = await centreOf(botRow(page, BOT_B));
  await page.mouse.move(bot.x, bot.y, { steps: 8 });
  await nextFrames(page, 2);
  await expect(highlight).toHaveCount(0);
  await page.mouse.up();
  await expect(overlay(page)).toHaveCount(0);
  expect(
    await page.evaluate(() => window.__taskPanelBotReorderProbe?.moves()),
  ).toEqual([]);
});

test("drops a nested thread on its own bot without changing bot order", async () => {
  const page = getPage();
  await serveDefaultOrder(page);
  await startDrag(page, grandchildThreadRow(page), "Alpha grandchild thread");
  const bot = await centreOf(botRow(page, BOT_A));
  await page.mouse.move(bot.x, bot.y, { steps: 8 });
  await expect(list(page).getByTestId("thread-parent-highlight")).toBeVisible();
  await page.mouse.up();
  await expect
    .poll(() => page.evaluate(() => window.__taskPanelBotReorderProbe?.moves()))
    .toEqual([
      {
        epicId: EPIC_ID,
        chatId: THREAD_GRANDCHILD_ID,
        newParentId: BOT_A,
        threadAction: "move",
      },
    ]);
  expect(await saves(page)).toEqual([]);
});

test("drops a nested thread directly on another thread", async () => {
  const page = getPage();
  await serveDefaultOrder(page);
  await startDrag(page, grandchildThreadRow(page), "Alpha grandchild thread");
  const parent = await centreOf(threadRow(page));
  await page.mouse.move(parent.x, parent.y, { steps: 8 });
  await expect(list(page).getByTestId("thread-parent-highlight")).toBeVisible();
  await page.mouse.up();
  await expect
    .poll(() => page.evaluate(() => window.__taskPanelBotReorderProbe?.moves()))
    .toEqual([
      {
        epicId: EPIC_ID,
        chatId: THREAD_GRANDCHILD_ID,
        newParentId: "bot-reorder-thread",
        threadAction: "move",
      },
    ]);
});

test("cancels a thread move if the highlighted bot starts changing computers", async () => {
  const page = getPage();
  await serveDefaultOrder(page);
  await startDrag(page, grandchildThreadRow(page), "Alpha grandchild thread");
  const bot = await centreOf(botRow(page, BOT_A));
  await page.mouse.move(bot.x, bot.y, { steps: 8 });
  const highlight = list(page).getByTestId("thread-parent-highlight");
  await expect(highlight).toBeVisible();
  await page.evaluate(
    (id) => window.__taskPanelBotReorderProbe?.setPendingMove(id, true),
    BOT_A,
  );
  await expect(highlight).toHaveCount(0);
  await page.mouse.up();
  await expect(overlay(page)).toHaveCount(0);
  expect(
    await page.evaluate(() => window.__taskPanelBotReorderProbe?.moves()),
  ).toEqual([]);
});

test("does not show a slot for a thread row", async () => {
  const page = getPage();
  await serveDefaultOrder(page);
  await startDrag(page, threadRow(page), "Alpha thread");
  const target = await pointAtTop(botRow(page, BOT_A));
  await page.mouse.move(target.x, target.y, { steps: 10 });
  await nextFrames(page, 2);
  await expect(list(page).getByTestId("task-panel-bot-order-slot")).toHaveCount(
    0,
  );
  await page.mouse.up();
  expect(await saves(page)).toEqual([]);
});

test("cancels a drop after the heading moves the list under a still pointer", async () => {
  const page = getPage();
  await serveDefaultOrder(page);
  await startDrag(page, botRow(page, BOT_B), BOT_B_NAME);
  const target = await pointAtTop(botRow(page, BOT_A));
  await page.mouse.move(target.x, target.y, { steps: 10 });
  await expect(slot(page, BOT_B)).toBeVisible();
  await list(page).evaluate((element) => {
    const heading = element.previousElementSibling;
    if (!(heading instanceof HTMLElement))
      throw new Error("Bots list has no heading sibling");
    heading.style.height = "100px";
  });
  await nextFrames(page, 2);
  await page.mouse.up();
  await expect(slot(page, BOT_B)).toHaveCount(0);
  expect(await saves(page)).toEqual([]);
  await expect(list(page).locator("..").getByRole("status")).toHaveText(
    "Reorder cancelled",
  );
  await expect(list(page).locator("..").getByRole("status")).toHaveCount(1);
});

test("cancels a drop after the Bots scroller moves under a still pointer", async () => {
  const page = getPage();
  await serveDefaultOrder(page);
  await startDrag(page, botRow(page, BOT_B), BOT_B_NAME);
  const target = await pointAtTop(botRow(page, BOT_A));
  await page.mouse.move(target.x, target.y, { steps: 10 });
  await expect(slot(page, BOT_B)).toBeVisible();
  await list(page)
    .locator("..")
    .evaluate((element) => {
      if (!(element instanceof HTMLElement))
        throw new Error("Bots scroller is not an HTML element");
      element.style.transform = "translateY(60px)";
    });
  await nextFrames(page, 2);
  await page.mouse.up();
  await expect(slot(page, BOT_B)).toHaveCount(0);
  expect(await saves(page)).toEqual([]);
  await expect(list(page).locator("..").getByRole("status")).toHaveText(
    "Reorder cancelled",
  );
});

test("cancels a drop after the Bots section moves outside the pointer", async () => {
  const page = getPage();
  await serveDefaultOrder(page);
  await startDrag(page, botRow(page, BOT_B), BOT_B_NAME);
  const target = await pointAtTop(botRow(page, BOT_A));
  await page.mouse.move(target.x, target.y, { steps: 10 });
  await expect(slot(page, BOT_B)).toBeVisible();
  await page.getByRole("region", { name: "Bots area" }).evaluate((element) => {
    if (!(element instanceof HTMLElement))
      throw new Error("Bots area is not an HTML element");
    element.style.transform = "translateX(270px)";
  });
  await nextFrames(page, 2);
  await page.mouse.up();
  await expect(slot(page, BOT_B)).toHaveCount(0);
  expect(await saves(page)).toEqual([]);
  await expect(list(page).locator("..").getByRole("status")).toHaveText(
    "Reorder cancelled",
  );
});

test("clears the slot when eligibility is lost during a drag", async () => {
  const page = getPage();
  await serveDefaultOrder(page);
  await startDrag(page, botRow(page, BOT_B), BOT_B_NAME);
  const target = await pointAtTop(botRow(page, BOT_A));
  await page.mouse.move(target.x, target.y, { steps: 10 });
  await expect(slot(page, BOT_B)).toBeVisible();
  await page.evaluate(() =>
    window.__taskPanelBotReorderProbe?.setPending("queued"),
  );
  await nextFrames(page, 2);
  await expect(list(page).getByTestId("task-panel-bot-order-slot")).toHaveCount(
    0,
  );
  await page.mouse.up();
  expect(await saves(page)).toEqual([]);
});

test("cancels when the dragged bot becomes pending move", async () => {
  const page = getPage();
  await serveDefaultOrder(page);
  await startDrag(page, botRow(page, BOT_B), BOT_B_NAME);
  const target = await pointAtTop(botRow(page, BOT_A));
  await page.mouse.move(target.x, target.y, { steps: 10 });
  await expect(slot(page, BOT_B)).toBeVisible();
  await page.evaluate(() =>
    window.__taskPanelBotReorderProbe?.setPendingMove("bot-reorder-b", true),
  );
  await expect(slot(page, BOT_B)).toHaveCount(0);
  await page.mouse.up();
  expect(await saves(page)).toEqual([]);
});

test("an own bot dropped on the message box mentions it without saving", async () => {
  const page = getPage();
  await serveDefaultOrder(page);
  await startDrag(page, botRow(page, BOT_B), BOT_B_NAME);
  const target = await centreOf(page.getByTestId("message-box-here-field"));
  await page.mouse.move(target.x, target.y, { steps: 10 });
  await expect(page.getByText("Drop to attach")).toBeVisible();
  await page.mouse.up();
  await expect
    .poll(() =>
      page.evaluate(() => window.__taskPanelBotReorderProbe?.mentions() ?? []),
    )
    .toEqual([BOT_B]);
  expect(await saves(page)).toEqual([]);
});

test("a worker stays pinned across virtual scrolling before its message-box drop", async () => {
  const page = getPage();
  const scrollport = await expandWorkers(page);
  const sourceId = "bot-reorder-worker-050";
  const source = workerRow(page, sourceId);
  await source.scrollIntoViewIfNeeded();
  await expect(source).toBeInViewport();
  await startDrag(page, source, "Worker 50");
  await page.evaluate(() => {
    const active = document.activeElement;
    if (active instanceof HTMLElement) active.blur();
  });
  await scrollport.evaluate((element) => {
    element.scrollTop = element.scrollHeight;
  });
  await expect(workerRow(page, "bot-reorder-worker-049")).toHaveCount(0);
  await expect(workerRow(page, "bot-reorder-worker-051")).toHaveCount(0);
  await expect(source).toHaveCount(1);

  const messageBox = page.getByTestId("message-box-here-field");
  await messageBox.scrollIntoViewIfNeeded();
  await expect(messageBox).toBeInViewport();
  const target = await centreOf(messageBox);
  await page.mouse.move(target.x, target.y, { steps: 10 });
  await expect(messageBox).toBeInViewport();
  await expect(page.getByText("Drop to attach")).toBeVisible();
  await page.mouse.up();
  await expect
    .poll(() =>
      page.evaluate(() => window.__taskPanelBotReorderProbe?.mentions() ?? []),
    )
    .toEqual([sourceId]);
  expect(await saves(page)).toEqual([]);
});

test("announces Escape cancellation after the pointer leaves the Bots list", async () => {
  const page = getPage();
  await serveDefaultOrder(page);
  await startDrag(page, teammateRow(page), TEAM_NAME);
  const target = await pointAtTop(botRow(page, BOT_A));
  await page.mouse.move(target.x, target.y, { steps: 10 });
  await expect(slotInList(page, 0, TEAM_ROW_KEY)).toBeVisible();
  const canvas = await page.getByTestId("canvas-surface").boundingBox();
  if (canvas === null) throw new Error("canvas surface has no layout box");
  await page.mouse.move(
    canvas.x + canvas.width / 2,
    canvas.y + canvas.height / 2,
  );
  await page.keyboard.press("Escape");
  await expect(list(page).locator("..").getByRole("status")).toContainText(
    "Reorder cancelled",
  );
  expect(await saves(page)).toEqual([]);
});

test("announces Escape after eligibility loss exactly once", async () => {
  const page = getPage();
  await serveDefaultOrder(page);
  await startDrag(page, teammateRow(page), TEAM_NAME);
  const target = await pointAtTop(botRow(page, BOT_A));
  await page.mouse.move(target.x, target.y, { steps: 10 });
  await expect(slotInList(page, 0, TEAM_ROW_KEY)).toBeVisible();
  await page.evaluate(() =>
    window.__taskPanelBotReorderProbe?.setPending("queued"),
  );
  await expect(slotInList(page, 0, TEAM_ROW_KEY)).toHaveCount(0);
  await page.keyboard.press("Escape");
  const status = list(page).locator("..").getByRole("status");
  await expect(status).toHaveText("Reorder cancelled");
  await expect(status).toHaveCount(1);
  expect(await saves(page)).toEqual([]);
});

test("Escape is announced only by the source list when two lists are mounted", async () => {
  const page = getPage();
  await page.evaluate(() =>
    window.__taskPanelBotReorderProbe?.setTwoLists(true),
  );
  await expect(list(page).nth(1)).toBeVisible();
  await serveDefaultOrder(page);
  await startDrag(page, teammateRow(page), TEAM_NAME);
  const target = await pointAtTop(botRow(page, BOT_A));
  await page.mouse.move(target.x, target.y, { steps: 10 });
  await expect(slotInList(page, 0, TEAM_ROW_KEY)).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(list(page).nth(0).locator("..").getByRole("status")).toHaveText(
    "Reorder cancelled",
  );
  await expect(list(page).nth(1).locator("..").getByRole("status")).toHaveText(
    "",
  );
  expect(await saves(page)).toEqual([]);
});

test("Bots list render counts are unchanged by reorder context", async () => {
  const page = getPage();
  await serveDefaultOrder(page);

  const measure = async (): Promise<ReadonlyArray<ReadonlyArray<number>>> => {
    // Escape ends the drag but leaves the pointer pressed over the composer.
    // Start both measurements with the same hover and button state.
    await page.mouse.up();
    const start = await centreOf(threadRow(page));
    await page.mouse.move(start.x, start.y);
    await nextFrames(page, 2);
    await page.evaluate(() =>
      window.__taskPanelBotReorderProbe?.startRenderMeasure(),
    );
    const unrelatedBefore = Number(
      await page.getByTestId("unrelated-count").textContent(),
    );
    await page.evaluate(() =>
      window.__taskPanelBotReorderProbe?.bumpUnrelated(),
    );
    await expect(page.getByTestId("unrelated-count")).toHaveText(
      String(unrelatedBefore + 1),
    );
    await page.evaluate(() =>
      window.__taskPanelBotReorderProbe?.sampleRenderCount(),
    );

    // Compare identical input events. Intermediate pointer moves can be
    // coalesced into different React commits depending on frame timing.
    await page.mouse.down();
    await page.mouse.move(start.x + 16, start.y + 6);
    await expect(overlay(page)).toBeVisible();
    await expect(overlay(page)).toContainText("Alpha thread");
    await nextFrames(page, 2);
    await page.evaluate(() =>
      window.__taskPanelBotReorderProbe?.sampleRenderCount(),
    );
    const composer = await centreOf(page.getByTestId("message-box-here-field"));
    await page.mouse.move(composer.x, composer.y);
    await nextFrames(page, 2);
    await page.evaluate(() =>
      window.__taskPanelBotReorderProbe?.sampleRenderCount(),
    );
    await page.keyboard.press("Escape");
    await expect(overlay(page)).toHaveCount(0);
    await page.evaluate(() =>
      window.__taskPanelBotReorderProbe?.sampleRenderCount(),
    );
    return page.evaluate(
      () => window.__taskPanelBotReorderProbe?.renderSamples() ?? [],
    );
  };

  await page.evaluate(() =>
    window.__taskPanelBotReorderProbe?.setEditsContext(true),
  );
  await nextFrames(page, 2);
  const withReorder = await measure();
  await page.evaluate(() =>
    window.__taskPanelBotReorderProbe?.setEditsContext(false),
  );
  await nextFrames(page, 2);
  const withoutReorder = await measure();
  await test.info().attach("render-count-sequences", {
    body: JSON.stringify({ withReorder, withoutReorder }),
    contentType: "application/json",
  });
  expect(withoutReorder).toEqual(withReorder);
  expect(withReorder).toHaveLength(4);
});

test("holds the reorder lock until the save finishes", async () => {
  const page = getPage();
  await serveDefaultOrder(page);
  await page.evaluate(() =>
    window.__taskPanelBotReorderProbe?.setOutcome("hold"),
  );
  await startDrag(page, botRow(page, BOT_B), BOT_B_NAME);
  const target = await pointAtTop(botRow(page, BOT_A));
  await page.mouse.move(target.x, target.y, { steps: 10 });
  await expect(slot(page, BOT_B)).toBeVisible();
  await page.mouse.up();
  await expect.poll(() => saves(page)).toHaveLength(1);

  await startDrag(page, botRow(page, BOT_C), BOT_C_NAME);
  const lockedTarget = await pointAtTop(botRow(page, BOT_A));
  await page.mouse.move(lockedTarget.x, lockedTarget.y, { steps: 10 });
  await nextFrames(page, 2);
  await expect(list(page).getByTestId("task-panel-bot-order-slot")).toHaveCount(
    0,
  );
  await page.mouse.up();
  await expect(teammateRow(page)).not.toHaveClass(/cursor-grab/);

  await page.evaluate(() => window.__taskPanelBotReorderProbe?.finish());
  await expect
    .poll(() => orderRowIds(page))
    .toEqual([BOT_B, BOT_A, BOT_C, TEAM_BOT]);
  await startDrag(page, botRow(page, BOT_C), BOT_C_NAME);
  const afterTarget = await pointAtTop(botRow(page, BOT_A));
  await page.mouse.move(afterTarget.x, afterTarget.y, { steps: 10 });
  await expect(slot(page, BOT_C)).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(slot(page, BOT_C)).toHaveCount(0);
  expect(await saves(page)).toHaveLength(1);
});

test("holds a served order steady through a drag, then shows it after Escape", async () => {
  const page = getPage();
  await serveDefaultOrder(page);
  const before = await orderRowIds(page);
  await startDrag(page, botRow(page, BOT_B), BOT_B_NAME);
  await page.evaluate(
    (entries) =>
      window.__taskPanelBotReorderProbe?.pushServedOrder(entries, "2"),
    [`me:${BOT_C}`, `me:${BOT_A}`, `me:${BOT_B}`, `t:${TEAM_BOT}`],
  );
  await nextFrames(page, 2);
  expect(await orderRowIds(page)).toEqual(before);
  await page.keyboard.press("Escape");
  await expect
    .poll(() => orderRowIds(page))
    .toEqual([BOT_C, BOT_A, BOT_B, TEAM_BOT]);
  expect(await saves(page)).toEqual([]);
});

test("drops in the blank tail after the last bot", async () => {
  const page = getPage();
  await serveDefaultOrder(page);
  await startDrag(page, botRow(page, BOT_B), BOT_B_NAME);
  const scrollArea = await list(page).locator("..").boundingBox();
  const lastRow = await teammateRow(page).boundingBox();
  if (scrollArea === null || lastRow === null)
    throw new Error("Bots list has no layout box");
  const y = Math.round(scrollArea.y + scrollArea.height - 8);
  expect(y).toBeGreaterThan(lastRow.y + lastRow.height);
  expect(y).toBeLessThan(scrollArea.y + scrollArea.height);
  await page.mouse.move(scrollArea.x + scrollArea.width / 2, y, { steps: 10 });
  await expect(slot(page, BOT_B)).toBeVisible();
  await page.mouse.up();
  await expect.poll(() => saves(page)).toHaveLength(1);
  expect((await saves(page))[0].entries.at(-1)).toBe(`me:${BOT_B}`);
  await expect
    .poll(() => orderRowIds(page))
    .toEqual([BOT_A, BOT_C, TEAM_BOT, BOT_B]);
});

test("scopes the slot to the list under the pointer", async () => {
  const page = getPage();
  await page.evaluate(() =>
    window.__taskPanelBotReorderProbe?.setTwoLists(true),
  );
  const secondList = list(page).nth(1);
  await expect(secondList).toBeVisible();
  await serveDefaultOrder(page);
  await startDrag(page, botRow(page, BOT_B), BOT_B_NAME);
  const target = await pointAtTop(
    secondList.locator(
      `[data-testid="task-panel-bot-row"][data-chat-id="${BOT_A}"]`,
    ),
  );
  await page.mouse.move(target.x, target.y, { steps: 10 });
  await expect(slotInList(page, 1, `bot:${BOT_B}`)).toBeVisible();
  await expect(slotInList(page, 0, `bot:${BOT_B}`)).toHaveCount(0);
  await expect(botRow(page, BOT_B)).toHaveCSS("opacity", "0.6");
  await page.mouse.up();
  await expect.poll(() => saves(page)).toHaveLength(1);
});

/** Opens the filter menu on its first row, which says the ordering. */
async function openFilterMenu(page: Page): Promise<Locator> {
  // The rail's filter is one of two on the page: the list's heading draws one.
  await page.getByTestId("task-panel-bots-filter").last().click();
  const ordering = page.getByRole("menuitem", { name: /^Ordering/ });
  await expect(ordering).toBeVisible();
  return ordering;
}

async function closeMenu(page: Page): Promise<void> {
  await page.keyboard.press("Escape");
  await expect(page.getByRole("menu")).toHaveCount(0);
}

test("a drag on a list sorted by name keeps what is on screen and turns the ordering to Custom", async () => {
  const page = getPage();
  const byHand = [`me:${BOT_C}`, `me:${BOT_B}`, `me:${BOT_A}`, `t:${TEAM_BOT}`];
  await page.evaluate(
    (entries) =>
      window.__taskPanelBotReorderProbe?.pushServedOrder(entries, "1"),
    byHand,
  );
  await expect
    .poll(() => orderRowIds(page))
    .toEqual([BOT_C, BOT_B, BOT_A, TEAM_BOT]);

  const ordering = await openFilterMenu(page);
  await ordering.click();
  await page.getByRole("menuitemradio", { name: "Name" }).click();
  await expect(ordering).toHaveText("OrderingName ↑");
  await closeMenu(page);
  await expect
    .poll(() => orderRowIds(page))
    .toEqual([BOT_A, BOT_B, BOT_C, TEAM_BOT]);

  // What the app keeps is read by a second page of the same browser: the
  // shared one must not reload. It reads the sort here, so that Custom after
  // the drop is what the drop left.
  const reopened = await page.context().newPage();
  await reopened.goto(page.url());
  await reopened.waitForFunction(
    "window.__taskPanelBotReorderProbe?.ready === true",
  );
  await expect(await openFilterMenu(reopened)).toHaveText("OrderingName ↑");
  await page.bringToFront();

  await startDrag(page, botRow(page, BOT_B), BOT_B_NAME);
  const target = await pointAtTop(botRow(page, BOT_A));
  await page.mouse.move(target.x, target.y, { steps: 10 });
  await expect(slot(page, BOT_B)).toBeVisible();
  await page.mouse.up();
  await expect.poll(() => saves(page)).toHaveLength(1);
  const dropped = [BOT_B, BOT_A, BOT_C, TEAM_BOT];
  const saved = [`me:${BOT_B}`, `me:${BOT_A}`, `me:${BOT_C}`, `t:${TEAM_BOT}`];
  expect((await saves(page))[0].entries).toEqual(saved);
  await expect.poll(() => orderRowIds(page)).toEqual(dropped);
  await expect(await openFilterMenu(page)).toHaveText("OrderingCustom");
  await closeMenu(page);

  await reopened.reload();
  await reopened.waitForFunction(
    "window.__taskPanelBotReorderProbe?.ready === true",
  );
  // The order is the computer's to keep; this page's stand-in serves it again.
  await reopened.evaluate(
    (entries) =>
      window.__taskPanelBotReorderProbe?.pushServedOrder(entries, "2"),
    saved,
  );
  await expect.poll(() => orderRowIds(reopened)).toEqual(dropped);
  await expect(await openFilterMenu(reopened)).toHaveText("OrderingCustom");
  await reopened.close();
});

for (const exit of ["leave", "Escape"] as const) {
  test(`the grabbed block returns immediately on ${exit} while neighbours slide`, async () => {
    const page = getPage();
    await serveDefaultOrder(page);
    const source = botRow(page, BOT_A);
    const start = await centreOf(source);
    const bottom = await centreOf(teammateRow(page));
    await page.mouse.move(start.x, start.y);
    await page.mouse.down();
    await page.mouse.move(start.x + 15, start.y + 4);
    await page.mouse.move(bottom.x, bottom.y, { steps: 10 });
    await expect
      .poll(() =>
        rowShell(page, BOT_B).evaluate(
          (row) => row instanceof HTMLElement && row.style.transform !== "",
        ),
      )
      .toBe(true);
    const region = list(page).first();
    const returning = await region.evaluateHandle((element) => {
      const shells = [
        ...element.querySelectorAll<HTMLElement>("[data-row-key]"),
      ];
      const shifted = shells.filter((row) => row.style.transform);
      const grabbed = shifted.filter(
        (row) =>
          row.dataset.rowKey === "bot:bot-reorder-a" ||
          row.dataset.rowKey?.startsWith("thread:"),
      );
      return {
        done: new Promise<{ grabbed: number; sliding: string[] }>((resolve) => {
          const observer = new MutationObserver(() => {
            if (
              element.querySelector('[data-testid="task-panel-bot-order-slot"]')
            )
              return;
            observer.disconnect();
            resolve({
              grabbed: grabbed.length,
              sliding: shifted
                .filter((row) =>
                  row
                    .getAnimations()
                    .some(
                      (a) =>
                        a instanceof CSSTransition &&
                        a.transitionProperty === "transform",
                    ),
                )
                .map((row) => row.dataset.rowKey ?? ""),
            });
          });
          observer.observe(element, { subtree: true, childList: true });
        }),
      };
    });
    if (exit === "leave") await page.mouse.move(bottom.x + 400, bottom.y);
    else await page.keyboard.press("Escape");
    const result = await returning.evaluate((value) => value.done);
    await returning.dispose();
    expect(result.grabbed).toBeGreaterThan(1);
    expect(result.sliding).toContain(`bot:${BOT_B}`);
    expect(result.sliding).not.toContain(`bot:${BOT_A}`);
    expect(result.sliding.some((key) => key.startsWith("thread:"))).toBe(false);
    await page.mouse.up();
  });
}
