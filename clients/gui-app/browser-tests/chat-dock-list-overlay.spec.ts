import { expect, test, type Locator, type Page } from "@playwright/test";

import { centreOf, fixture, nextFrames } from "./support/fixtures.ts";

// Chip-opened dock lists lie OVER the conversation instead of pushing messages
// up: across every animation frame of opening, swapping and closing a list,
// the transcript scroller box, its scrollTop, the last row's top, every row's
// height and the bottom inset passed to the transcript stay unchanged.
// Default-preset expanded rows and short-landscape phone strips still make room.

const SCROLLER = '[data-testid="chat-messages-scroll"]';
const COMPOSER = "[data-composer-shell]";
const PANE = "[data-chat-pane]";
const CHIP_ROW = '[data-testid="chat-dock-chip-row"]';
const WORKERS_CHIP = '[data-testid="courier-workers-chip"]';
const FILES_CHIP = '[data-testid="chat-dock-chip-filesChanged"]';
const TODO_CHIP = '[data-testid="chat-dock-chip-todo"]';
const REQUESTS_CHIP = '[data-testid="chat-dock-requests-chip"]';
const PHONE_CHIP_BUTTON = "[data-dock-phone-chip] button";
const WORKER_LIST = '[data-worker-list="working"]';
const ATTACHED_PANEL = '[data-testid="chat-dock-attached-panel"]';
const ATTACHED_SLOT = '[data-testid="chat-dock-attached-panel-slot"]';
const SWITCHER = '[data-testid="chat-dock-switcher"]';
const FILES_LIST = '[data-testid="accumulated-changes-list"]';
const REQUESTS_LIST = '[data-testid="open-requests-list"]';
const QUEUE_LIST = '[data-testid="queued-message-list"]';
const CHILD_STACK = '[data-testid="child-request-stack"]';
const DEFAULT_FILES_PANEL = '[data-testid="accumulated-changes-panel"]';
const DEFAULT_FILES_BODY =
  '[data-testid="accumulated-changes-panel"] [data-native-scrollbar="true"]';
const OVERLAY_MENU = '[data-testid="dock-overlay-menu"]';

test.use({
  viewport: { width: 1000, height: 700 },
  deviceScaleFactor: 1,
  colorScheme: "light",
});

async function openFollowOverlay(
  page: Page,
  params: Record<string, string>,
): Promise<void> {
  const query = new URLSearchParams({
    dock: "overlay",
    workers: "11",
    ...params,
  });
  await page.goto(`${fixture("chat-send-follow")}?${query.toString()}`);
  await page.waitForFunction(
    () =>
      window.__followDriver?.ready === true &&
      window.__dockOverlay !== undefined,
  );
  await page.evaluate(() => {
    window.__followDriver?.open("idle");
  });
  await page.waitForFunction(
    (selector) => document.querySelector(selector) !== null,
    SCROLLER,
  );
  await expect(page.locator(COMPOSER)).toBeVisible();
  await page.evaluate((selector) => {
    const node = document.querySelector<HTMLElement>(selector);
    node?.scrollTo({ top: node.scrollHeight });
  }, SCROLLER);
  await expect
    .poll(async () =>
      page.evaluate(() => {
        const reading = window.__followDriver?.probe();
        return (
          reading !== undefined &&
          reading.mode === "following-end" &&
          reading.distance <= 1
        );
      }),
    )
    .toBe(true);
  await nextFrames(page, 10);
}

async function openLowerDockFixture(
  page: Page,
  params: Record<string, string>,
): Promise<void> {
  const query = new URLSearchParams({
    working: "agents",
    agents: "11",
    chips: "many",
    view: "bots",
    chat: "bot",
    preset: "compact",
    theme: "light",
    doing: "thinking",
    ...params,
  });
  await page.goto(`${fixture("chat-lower-dock-row")}?${query.toString()}`);
  await page.waitForFunction(() => window.__lowerDock?.ready === true);
  await expect(page.locator(COMPOSER)).toBeVisible();
  await expect(
    page.locator('[data-testid="chat-dock-compact-strip"]'),
  ).toBeVisible();
  await nextFrames(page, 4);
}

async function assertListFitsSplitPane(
  page: Page,
  list: Locator,
  listSelector: string,
): Promise<void> {
  const boxes = await page.evaluate(
    ([paneSelector, chipRowSelector, listSelector]) => {
      const pane = document.querySelector<HTMLElement>(paneSelector);
      const chipRow = document.querySelector<HTMLElement>(chipRowSelector);
      const openList = document.querySelector<HTMLElement>(listSelector);
      if (pane === null || chipRow === null || openList === null) return null;
      return {
        paneTop: pane.getBoundingClientRect().top,
        chipLineTop: chipRow.getBoundingClientRect().top,
        listTop: openList.getBoundingClientRect().top,
      };
    },
    [PANE, CHIP_ROW, listSelector] as const,
  );
  if (boxes === null) throw new Error("missing split pane, chip line, or list");
  expect(boxes.chipLineTop).toBeGreaterThanOrEqual(boxes.paneTop);
  expect(boxes.listTop).toBeGreaterThanOrEqual(boxes.paneTop);

  const metrics = await list.evaluate((element) => {
    const before = element.scrollTop;
    element.scrollTop = 60;
    return {
      scrollHeight: element.scrollHeight,
      clientHeight: element.clientHeight,
      before,
      after: element.scrollTop,
    };
  });
  expect(metrics.scrollHeight).toBeGreaterThan(metrics.clientHeight);
  expect(metrics.after).toBeGreaterThan(metrics.before);
}

async function assertChipLineStaysInsidePaneUntilSettled(
  page: Page,
  click: () => Promise<void>,
): Promise<void> {
  await page.evaluate(
    ([paneSelector, chipRowSelector]) => {
      const recorder = document.createElement("span");
      recorder.hidden = true;
      recorder.setAttribute("data-dock-line-frame-recorder", "");
      document.body.append(recorder);
      const gaps: number[] = [];
      let lastPaneTop: number | null = null;
      let lastChipRowTop: number | null = null;
      let stableFrames = 0;
      let frameCount = 0;
      const sample = (): void => {
        frameCount += 1;
        if (frameCount >= 600) {
          recorder.dataset.frameCapReached = "true";
          recorder.dataset.complete = "true";
          return;
        }
        const pane = document.querySelector<HTMLElement>(paneSelector);
        const chipRow = document.querySelector<HTMLElement>(chipRowSelector);
        if (pane === null || chipRow === null) {
          throw new Error("missing pane or dock chip row during animation");
        }
        const paneTop = pane.getBoundingClientRect().top;
        const chipRowTop = chipRow.getBoundingClientRect().top;
        const gap = chipRowTop - paneTop;
        gaps.push(gap);
        if (paneTop === lastPaneTop && chipRowTop === lastChipRowTop) {
          stableFrames += 1;
        } else {
          stableFrames = 0;
        }
        lastPaneTop = paneTop;
        lastChipRowTop = chipRowTop;
        const animationsRunning = document
          .getAnimations()
          .some(
            (animation) =>
              animation.playState === "running" || animation.pending,
          );
        if (
          recorder.dataset.clickCompleted === "true" &&
          stableFrames >= 8 &&
          !animationsRunning
        ) {
          recorder.dataset.minimumGap = String(Math.min(...gaps));
          recorder.dataset.frameCount = String(gaps.length);
          recorder.dataset.complete = "true";
          return;
        }
        requestAnimationFrame(sample);
      };
      sample();
    },
    [PANE, CHIP_ROW] as const,
  );

  await click();
  const recorder = page.locator("[data-dock-line-frame-recorder]");
  await recorder.evaluate((element) => {
    element.setAttribute("data-click-completed", "true");
  });
  await expect(recorder).toHaveAttribute("data-complete", "true");
  const result = await recorder.evaluate((element) => ({
    minimumGap: Number(element.getAttribute("data-minimum-gap")),
    frameCount: Number(element.getAttribute("data-frame-count")),
  }));
  const frameCapReached = await recorder.getAttribute("data-frame-cap-reached");
  await recorder.evaluate((element) => element.remove());
  expect(frameCapReached).toBeNull();
  expect(result.frameCount).toBeGreaterThan(5);
  expect(result.minimumGap).toBeGreaterThanOrEqual(0);
}

async function scrollUpAsReader(page: Page): Promise<void> {
  await page.evaluate((selector) => {
    const node = document.querySelector<HTMLElement>(selector);
    if (node === null) return;
    node.scrollTo({ top: Math.max(0, node.scrollTop - 360) });
  }, SCROLLER);
  await expect
    .poll(async () =>
      page.evaluate(() => {
        const reading = window.__followDriver?.probe();
        return reading !== undefined && reading.mode !== "following-end";
      }),
    )
    .toBe(true);
  await nextFrames(page, 6);
}

async function waitForStableHeight(
  page: Page,
  locator: Locator,
): Promise<void> {
  await expect(locator).toBeVisible();
  await expect
    .poll(async () => {
      const first = (await locator.boundingBox())?.height ?? 0;
      await nextFrames(page, 2);
      const second = (await locator.boundingBox())?.height ?? 0;
      return first > 0 && Math.abs(second - first) < 0.5;
    })
    .toBe(true);
}

async function waitForStableBoxAcrossFrames(locator: Locator): Promise<void> {
  await expect(locator).toBeVisible();
  const settled = await locator.evaluate(
    (element) =>
      new Promise<boolean>((resolve) => {
        let previous: ReadonlyArray<number> | null = null;
        let stableFrames = 0;
        let frameCount = 0;
        const sample = (): void => {
          frameCount += 1;
          if (frameCount > 600) {
            resolve(false);
            return;
          }
          const rect = element.getBoundingClientRect();
          const current = [rect.x, rect.y, rect.width, rect.height];
          const previousBox = previous;
          if (
            previousBox !== null &&
            current.every((value, index) => value === previousBox[index])
          ) {
            stableFrames += 1;
          } else {
            stableFrames = 0;
          }
          previous = current;
          if (stableFrames >= 4) {
            resolve(true);
            return;
          }
          requestAnimationFrame(sample);
        };
        requestAnimationFrame(sample);
      }),
  );
  expect(settled).toBe(true);
}

/**
 * Samples every animation frame until the transcript geometry settles with no
 * running animation, then checks the scroller, rows and bottom inset.
 */
async function assertUnmovedAcrossFrames(
  page: Page,
  action: () => Promise<void>,
): Promise<void> {
  const baseline = await page.evaluate((scrollerSelector) => {
    const scroller = document.querySelector<HTMLElement>(scrollerSelector);
    if (scroller === null || window.__dockOverlay === undefined) {
      throw new Error("scroller or dock overlay probe missing");
    }
    const rows = Array.from(
      scroller.querySelectorAll<HTMLElement>("[data-message-id]"),
    );
    const lastRow = rows.at(-1);
    if (lastRow === undefined || lastRow.dataset.messageId === undefined) {
      throw new Error("no transcript rows");
    }
    const rowHeights: Record<string, number> = {};
    for (const row of rows) {
      const id = row.dataset.messageId;
      if (id !== undefined) {
        rowHeights[id] = row.getBoundingClientRect().height;
      }
    }
    const rect = scroller.getBoundingClientRect();
    const initial: OverlayFrameBaseline = {
      scrollerTop: rect.top,
      scrollerHeight: rect.height,
      scrollTop: scroller.scrollTop,
      lastRowKey: lastRow.dataset.messageId,
      lastRowTop: lastRow.getBoundingClientRect().top,
      inset: window.__dockOverlay.inset(),
      rowHeights,
    };
    const samples: OverlayFrameSample[] = [];
    let actionCompleted = false;
    let frameCount = 0;
    let stableFrames = 0;
    let previous: OverlayFrameSample | null = null;
    const finish = (settled: boolean): void => {
      window.__overlayFrameResult = {
        baseline: initial,
        samples,
        settled,
      };
    };
    const measureSample = (
      element: HTMLElement,
      inset: number,
    ): OverlayFrameSample => {
      const rect = element.getBoundingClientRect();
      const rowHeights: Record<string, number> = {};
      let lastRowTop: number | null = null;
      for (const row of element.querySelectorAll<HTMLElement>(
        "[data-message-id]",
      )) {
        const id = row.dataset.messageId;
        if (id === undefined) continue;
        const rowRect = row.getBoundingClientRect();
        rowHeights[id] = rowRect.height;
        if (id === initial.lastRowKey) lastRowTop = rowRect.top;
      }
      return {
        scrollerTop: rect.top,
        scrollerHeight: rect.height,
        scrollTop: element.scrollTop,
        lastRowTop,
        inset,
        rowHeights,
      };
    };
    const samplesMatch = (
      previousSample: OverlayFrameSample | null,
      currentSample: OverlayFrameSample,
    ): boolean => {
      if (previousSample === null) return false;
      const previousRows = Object.entries(previousSample.rowHeights);
      return (
        previousSample.scrollerTop === currentSample.scrollerTop &&
        previousSample.scrollerHeight === currentSample.scrollerHeight &&
        previousSample.scrollTop === currentSample.scrollTop &&
        previousSample.lastRowTop === currentSample.lastRowTop &&
        previousSample.inset === currentSample.inset &&
        previousRows.length === Object.keys(currentSample.rowHeights).length &&
        previousRows.every(
          ([id, height]) => currentSample.rowHeights[id] === height,
        )
      );
    };
    const animationsRunning = (): boolean =>
      document
        .getAnimations()
        .some(
          (animation) => animation.playState === "running" || animation.pending,
        );
    const keepSampling = (): boolean => {
      if (actionCompleted && stableFrames >= 8 && !animationsRunning()) {
        finish(true);
        return false;
      }
      if (frameCount >= 600) {
        finish(false);
        return false;
      }
      return true;
    };
    const record = () => {
      frameCount += 1;
      const scroller = document.querySelector<HTMLElement>(scrollerSelector);
      if (scroller !== null && window.__dockOverlay !== undefined) {
        const current = measureSample(scroller, window.__dockOverlay.inset());
        samples.push(current);
        stableFrames = samplesMatch(previous, current) ? stableFrames + 1 : 0;
        previous = current;
      } else {
        stableFrames = 0;
      }
      if (!keepSampling()) return;
      requestAnimationFrame(record);
    };
    requestAnimationFrame(record);
    window.__overlayFrameStop = () => {
      actionCompleted = true;
    };
    return initial;
  }, SCROLLER);

  await action();
  await page.evaluate(() => {
    if (window.__overlayFrameStop === undefined) {
      throw new Error("recorder stop hook missing");
    }
    window.__overlayFrameStop();
  });
  await page.waitForFunction(() => window.__overlayFrameResult !== undefined);

  const result = await page.evaluate(() => {
    const finished = window.__overlayFrameResult;
    delete window.__overlayFrameResult;
    delete window.__overlayFrameStop;
    if (finished === undefined) throw new Error("recorder did not finish");
    return finished;
  });

  expect(result.settled).toBe(true);
  expect(result.samples.length).toBeGreaterThan(5);
  for (const sample of result.samples) {
    expect(sample.scrollerTop).toBe(baseline.scrollerTop);
    expect(sample.scrollerHeight).toBe(baseline.scrollerHeight);
    expect(sample.scrollTop).toBe(baseline.scrollTop);
    expect(sample.lastRowTop).toBe(baseline.lastRowTop);
    expect(sample.inset).toBe(baseline.inset);
    for (const [id, height] of Object.entries(baseline.rowHeights)) {
      expect(Object.hasOwn(sample.rowHeights, id)).toBe(true);
      expect(sample.rowHeights[id]).toBe(height);
    }
  }
}

test.describe("desktop 1000x700: opening and closing a list never moves the conversation", () => {
  for (const mode of ["following", "scrolled-up"] as const) {
    test(`files changed, todo, and 11-worker lists (${mode})`, async ({
      page,
    }) => {
      await openFollowOverlay(page, { workers: "11" });
      if (mode === "scrolled-up") {
        await scrollUpAsReader(page);
      }

      // Files changed: open and close
      await assertUnmovedAcrossFrames(page, async () => {
        await page.locator(FILES_CHIP).click();
        await waitForStableHeight(page, page.locator(ATTACHED_PANEL));
      });
      await assertUnmovedAcrossFrames(page, async () => {
        await page.locator(FILES_CHIP).click();
        await expect(page.locator(ATTACHED_SLOT)).toHaveCount(0);
      });

      // Todo: open and close
      await assertUnmovedAcrossFrames(page, async () => {
        await page.locator(TODO_CHIP).click();
        await waitForStableHeight(page, page.locator(ATTACHED_PANEL));
      });
      await assertUnmovedAcrossFrames(page, async () => {
        await page.locator(TODO_CHIP).click();
        await expect(page.locator(ATTACHED_SLOT)).toHaveCount(0);
      });

      // Workers (11): open and close
      await assertUnmovedAcrossFrames(page, async () => {
        await page.locator(WORKERS_CHIP).click();
        await waitForStableHeight(page, page.locator(WORKER_LIST));
      });
      await assertUnmovedAcrossFrames(page, async () => {
        await page.locator(WORKERS_CHIP).click();
        await expect(page.locator(WORKER_LIST)).toHaveCount(0);
      });
    });
  }
});

test.describe("phone 390x844: opening, swapping and closing lists never moves the conversation", () => {
  test.use({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 1 });

  for (const mode of ["following", "scrolled-up"] as const) {
    test(`phone chip and switcher (${mode})`, async ({ page }) => {
      await openFollowOverlay(page, { workers: "11" });
      if (mode === "scrolled-up") {
        await scrollUpAsReader(page);
      }

      // Open phone chip (opens Workers list + switcher)
      await assertUnmovedAcrossFrames(page, async () => {
        await page.locator(PHONE_CHIP_BUTTON).click();
        await expect(page.locator(SWITCHER)).toBeVisible();
        await waitForStableHeight(page, page.locator(WORKER_LIST));
      });

      // Swap to Files changed in switcher
      await assertUnmovedAcrossFrames(page, async () => {
        await page
          .locator(SWITCHER)
          .getByRole("tab", { name: /files/i })
          .click();
        await waitForStableHeight(page, page.locator(ATTACHED_PANEL));
      });

      // Swap to Todo in switcher
      await assertUnmovedAcrossFrames(page, async () => {
        await page
          .locator(SWITCHER)
          .getByRole("tab", { name: /todo/i })
          .click();
        await waitForStableHeight(page, page.locator(ATTACHED_PANEL));
      });

      // Close via phone chip
      await assertUnmovedAcrossFrames(page, async () => {
        await page.locator(PHONE_CHIP_BUTTON).click();
        await expect(page.locator(SWITCHER)).toHaveCount(0);
        await expect(page.locator(ATTACHED_SLOT)).toHaveCount(0);
      });
    });
  }
});

test.describe("close and stay-open paths on desktop", () => {
  test("Escape returns focus to chip, chip toggle closes, outside click closes and reaches target, another chip swaps", async ({
    page,
  }) => {
    await openFollowOverlay(page, { workers: "11" });

    // 1. Escape inside the list closes it and returns focus to its chip
    await page.locator(WORKERS_CHIP).click();
    await expect(page.locator(WORKER_LIST)).toBeVisible();
    await page.locator(`${WORKER_LIST} button`).first().focus();
    await page.keyboard.press("Escape");
    await expect(page.locator(WORKER_LIST)).toHaveCount(0);
    await expect(page.locator(WORKERS_CHIP)).toBeFocused();

    // 2. Clicking the chip again closes it
    await page.locator(FILES_CHIP).click();
    await expect(page.locator(ATTACHED_PANEL)).toBeVisible();
    await page.locator(FILES_CHIP).click();
    await expect(page.locator(ATTACHED_SLOT)).toHaveCount(0);

    // 3. Another chip swaps the open list
    await page.locator(WORKERS_CHIP).click();
    await expect(page.locator(WORKER_LIST)).toBeVisible();
    await page.locator(FILES_CHIP).click();
    await expect(page.locator(WORKER_LIST)).toHaveCount(0);
    await waitForStableHeight(page, page.locator(ATTACHED_PANEL));

    // 4. Outside click on the conversation closes the list AND reaches its target
    const targetPoint = await page.evaluate(
      ([scrollerSel, chipRowSel]) => {
        const scroller = document.querySelector<HTMLElement>(scrollerSel);
        const chipRow = document.querySelector<HTMLElement>(chipRowSel);
        if (scroller === null || chipRow === null) return null;
        const scrollerRect = scroller.getBoundingClientRect();
        const lineTop = chipRow.getBoundingClientRect().top;
        const x = Math.round(scrollerRect.left + 120);
        const y = Math.round(lineTop - 24);
        if (y <= scrollerRect.top) return null;
        const hit = document.elementFromPoint(x, y);
        if (
          hit === null ||
          !scroller.contains(hit) ||
          hit.closest("[data-chat-lower-surfaces-overlay]") !== null
        ) {
          return null;
        }
        hit.setAttribute("data-outside-click-target", "1");
        hit.setAttribute("data-outside-click-count", "0");
        hit.addEventListener("click", () => {
          const prev = Number(
            hit.getAttribute("data-outside-click-count") ?? "0",
          );
          hit.setAttribute("data-outside-click-count", String(prev + 1));
        });
        return { x, y };
      },
      [SCROLLER, '[data-testid="chat-dock-chip-row"]'] as const,
    );
    if (targetPoint === null) {
      throw new Error("no conversation target above the open list");
    }
    await page.mouse.click(targetPoint.x, targetPoint.y);
    await expect(page.locator(ATTACHED_SLOT)).toHaveCount(0);
    const clicksOnTarget = await page.evaluate(() => {
      const hit = document.querySelector('[data-outside-click-target="1"]');
      return Number(hit?.getAttribute("data-outside-click-count") ?? "0");
    });
    expect(clicksOnTarget).toBe(1);
  });

  test("stays open on click inside list, click in menu, and selection drag starting inside list and ending outside", async ({
    page,
  }) => {
    await openFollowOverlay(page, { workers: "11" });
    await page.locator(FILES_CHIP).click();
    await waitForStableHeight(page, page.locator(ATTACHED_PANEL));

    // 1. Click inside the list keeps it open
    const listBox = await page.locator(ATTACHED_PANEL).boundingBox();
    if (listBox === null) throw new Error("attached panel missing box");
    await page.mouse.click(
      listBox.x + listBox.width / 2,
      listBox.y + listBox.height / 2,
    );
    await nextFrames(page, 4);
    await expect(page.locator(ATTACHED_PANEL)).toBeVisible();

    // 2. Click inside a layered [role="menu"] keeps it open
    await page.evaluate(() => {
      window.__dockOverlay?.setMenuOpen(true);
    });
    await expect(page.locator(OVERLAY_MENU)).toBeVisible();
    await page.locator(`${OVERLAY_MENU} [role="menuitem"]`).click();
    await nextFrames(page, 4);
    await expect(page.locator(ATTACHED_PANEL)).toBeVisible();
    await page.evaluate(() => {
      window.__dockOverlay?.setMenuOpen(false);
    });

    // 3. Selection drag starting inside the list and released outside keeps it open
    const scrollerBox = await page.locator(SCROLLER).boundingBox();
    if (scrollerBox === null) throw new Error("scroller missing box");
    await page.mouse.move(
      listBox.x + listBox.width / 2,
      listBox.y + listBox.height / 2,
    );
    await page.mouse.down();
    await page.mouse.move(scrollerBox.x + 40, scrollerBox.y + 40, { steps: 5 });
    await page.mouse.up();
    await nextFrames(page, 4);
    await expect(page.locator(ATTACHED_PANEL)).toBeVisible();
  });
});

test.describe("short pane 1000x360: list stays inside pane and scrolls", () => {
  test.use({ viewport: { width: 1000, height: 360 }, deviceScaleFactor: 1 });

  test("11 workers list stays inside pane top and scrolls", async ({
    page,
  }) => {
    await openFollowOverlay(page, { workers: "11" });
    await page.locator(WORKERS_CHIP).click();
    await waitForStableHeight(page, page.locator(WORKER_LIST));

    const paneBox = await page.locator(PANE).boundingBox();
    const listBox = await page.locator(WORKER_LIST).boundingBox();
    if (paneBox === null || listBox === null) {
      throw new Error("missing pane or worker list box");
    }
    expect(listBox.y).toBeGreaterThanOrEqual(paneBox.y);

    const scrollMetrics = await page.locator(WORKER_LIST).evaluate((el) => {
      const before = el.scrollTop;
      el.scrollTop = 60;
      return {
        scrollHeight: el.scrollHeight,
        clientHeight: el.clientHeight,
        before,
        after: el.scrollTop,
      };
    });
    expect(scrollMetrics.scrollHeight).toBeGreaterThan(
      scrollMetrics.clientHeight,
    );
    expect(scrollMetrics.after).toBeGreaterThan(scrollMetrics.before);
  });

  test("long files changed list stays inside pane top and scrolls", async ({
    page,
  }) => {
    await openFollowOverlay(page, { workers: "3", longFiles: "1" });
    await page.locator(FILES_CHIP).click();
    await waitForStableHeight(page, page.locator(ATTACHED_PANEL));

    const paneBox = await page.locator(PANE).boundingBox();
    const panelBox = await page.locator(ATTACHED_PANEL).boundingBox();
    if (paneBox === null || panelBox === null) {
      throw new Error("missing pane or attached panel box");
    }
    expect(panelBox.y).toBeGreaterThanOrEqual(paneBox.y);

    const scrollMetrics = await page.locator(FILES_LIST).evaluate((el) => {
      const before = el.scrollTop;
      el.scrollTop = 60;
      return {
        scrollHeight: el.scrollHeight,
        clientHeight: el.clientHeight,
        before,
        after: el.scrollTop,
      };
    });
    expect(scrollMetrics.scrollHeight).toBeGreaterThan(
      scrollMetrics.clientHeight,
    );
    expect(scrollMetrics.after).toBeGreaterThan(scrollMetrics.before);
  });
});

test.describe("tall window with a short split pane: lists fit through every switch", () => {
  test.use({ viewport: { width: 1000, height: 960 }, deviceScaleFactor: 1 });

  test("Workers, Files changed and Needs you stay inside the pane with a 14-message queue", async ({
    page,
  }) => {
    await openLowerDockFixture(page, {
      paneHeight: "600",
      queueCount: "14",
      longFiles: "1",
      requests: "14",
    });
    await expect(page.locator(REQUESTS_CHIP)).toBeVisible();
    const queue = page.locator(QUEUE_LIST);
    await expect(queue).toBeVisible();
    const queueHeight = await queue.evaluate(
      (element) => element.getBoundingClientRect().height,
    );
    expect(queueHeight).toBeGreaterThan(250);

    await assertChipLineStaysInsidePaneUntilSettled(page, () =>
      page.locator(WORKERS_CHIP).click(),
    );
    await waitForStableHeight(page, page.locator(WORKER_LIST));
    await assertListFitsSplitPane(page, page.locator(WORKER_LIST), WORKER_LIST);
    expect(
      await queue.evaluate((element) => element.getBoundingClientRect().height),
    ).toBe(queueHeight);

    await assertChipLineStaysInsidePaneUntilSettled(page, () =>
      page.locator(FILES_CHIP).click(),
    );
    await waitForStableHeight(page, page.locator(ATTACHED_PANEL));
    await assertListFitsSplitPane(page, page.locator(FILES_LIST), FILES_LIST);
    expect(
      await queue.evaluate((element) => element.getBoundingClientRect().height),
    ).toBe(queueHeight);

    const chip = page.locator(REQUESTS_CHIP);
    await assertChipLineStaysInsidePaneUntilSettled(page, () => chip.click());
    const list = page.locator(REQUESTS_LIST);
    await waitForStableHeight(page, list);
    await assertListFitsSplitPane(page, list, REQUESTS_LIST);

    await assertChipLineStaysInsidePaneUntilSettled(page, () =>
      page.locator(WORKERS_CHIP).click(),
    );
    await waitForStableHeight(page, page.locator(WORKER_LIST));
    await assertListFitsSplitPane(page, page.locator(WORKER_LIST), WORKER_LIST);
    expect(
      await queue.evaluate((element) => element.getBoundingClientRect().height),
    ).toBe(queueHeight);
  });
});

test.describe("Needs you keeps child request space while its list is open", () => {
  test.use({ viewport: { width: 1000, height: 700 }, deviceScaleFactor: 1 });

  test("child cards become inert in the list and return on close without changing the transcript inset", async ({
    page,
  }) => {
    await openLowerDockFixture(page, { childRequests: "1" });
    const stack = page.locator(CHILD_STACK);
    await expect(stack).toBeVisible();
    const focusTarget = stack.locator("button, a[href]").first();
    await expect(focusTarget).toBeVisible();
    await focusTarget.focus();
    await expect(focusTarget).toBeFocused();

    const transcript = page.locator('[data-testid="lower-dock-transcript"]');
    const insetBefore = await transcript.evaluate(
      (element) => getComputedStyle(element).paddingBottom,
    );
    const chip = page.locator(REQUESTS_CHIP);
    await expect(chip).toBeVisible();
    await chip.click();
    await expect(page.locator(REQUESTS_LIST)).toBeVisible();
    await expect(stack).toBeHidden();
    const inertWhileOpen = await stack.evaluate((element) => {
      const slot = element.closest("[inert]");
      return (
        slot !== null &&
        slot.getAttribute("aria-hidden") === "true" &&
        getComputedStyle(element).visibility === "hidden"
      );
    });
    expect(inertWhileOpen).toBe(true);
    const focusWasBlocked = await focusTarget.evaluate((element) => {
      if (!(element instanceof HTMLElement)) {
        throw new Error("child request focus target is not an HTML element");
      }
      element.focus();
      return document.activeElement !== element;
    });
    expect(focusWasBlocked).toBe(true);
    expect(
      await transcript.evaluate(
        (element) => getComputedStyle(element).paddingBottom,
      ),
    ).toBe(insetBefore);

    await chip.click();
    await expect(page.locator(REQUESTS_LIST)).toHaveCount(0);
    await expect(stack).toBeVisible();
    expect(
      await transcript.evaluate(
        (element) => getComputedStyle(element).paddingBottom,
      ),
    ).toBe(insetBefore);
  });
});

test.describe("emptying content and switching chat leave the transcript inset intact", () => {
  test("emptying workers while list is open keeps the inset and last message above the message box", async ({
    page,
  }) => {
    await openFollowOverlay(page, { workers: "11" });
    const closedInset = await page.evaluate(
      () => window.__dockOverlay?.inset() ?? 0,
    );

    await page.locator(WORKERS_CHIP).click();
    await waitForStableHeight(page, page.locator(WORKER_LIST));

    await page.evaluate(() => {
      window.__dockOverlay?.setWorkers(0);
    });
    await expect(page.locator(WORKER_LIST)).toHaveCount(0);
    await nextFrames(page, 6);

    const afterInset = await page.evaluate(
      () => window.__dockOverlay?.inset() ?? 0,
    );
    expect(afterInset).toBe(closedInset);

    const clearance = await page.evaluate(
      ([scrollerSel, composerSel]) => {
        const scroller = document.querySelector<HTMLElement>(scrollerSel);
        const composer = document.querySelector<HTMLElement>(composerSel);
        const lastRow =
          scroller?.querySelectorAll<HTMLElement>("[data-message-id]");
        const last = lastRow ? lastRow[lastRow.length - 1] : undefined;
        if (!composer || !last) return null;
        return {
          lastBottom: last.getBoundingClientRect().bottom,
          composerTop: composer.getBoundingClientRect().top,
        };
      },
      [SCROLLER, COMPOSER] as const,
    );
    if (clearance === null) {
      throw new Error("missing transcript or composer box");
    }
    expect(clearance.lastBottom).toBeLessThanOrEqual(clearance.composerTop + 1);
  });

  test("switching chat while a list is open closes it and keeps the inset and last message above the message box", async ({
    page,
  }) => {
    await openFollowOverlay(page, { workers: "11" });
    const closedInset = await page.evaluate(
      () => window.__dockOverlay?.inset() ?? 0,
    );

    await page.locator(FILES_CHIP).click();
    await waitForStableHeight(page, page.locator(ATTACHED_PANEL));

    await page.evaluate(() => {
      window.__dockOverlay?.switchChat("chat-follow-other");
    });
    await expect(page.locator(ATTACHED_SLOT)).toHaveCount(0);
    await nextFrames(page, 6);

    const afterInset = await page.evaluate(
      () => window.__dockOverlay?.inset() ?? 0,
    );
    expect(afterInset).toBe(closedInset);

    const clearance = await page.evaluate(
      ([scrollerSel, composerSel]) => {
        const scroller = document.querySelector<HTMLElement>(scrollerSel);
        const composer = document.querySelector<HTMLElement>(composerSel);
        const lastRow =
          scroller?.querySelectorAll<HTMLElement>("[data-message-id]");
        const last = lastRow ? lastRow[lastRow.length - 1] : undefined;
        if (!composer || !last) return null;
        return {
          lastBottom: last.getBoundingClientRect().bottom,
          composerTop: composer.getBoundingClientRect().top,
        };
      },
      [SCROLLER, COMPOSER] as const,
    );
    if (clearance === null) {
      throw new Error("missing transcript or composer box");
    }
    expect(clearance.lastBottom).toBeLessThanOrEqual(clearance.composerTop + 1);
  });
});

test.describe("unchanged cases that still make room", () => {
  test("default preset expanded row still grows the transcript inset", async ({
    page,
  }) => {
    await openFollowOverlay(page, { preset: "default", workers: "0" });
    const beforeInset = await page.evaluate(
      () => window.__dockOverlay?.inset() ?? 0,
    );

    const trigger = page
      .locator(`${DEFAULT_FILES_PANEL} button[aria-expanded]`)
      .first();
    await trigger.click();
    await expect(trigger).toHaveAttribute("aria-expanded", "true");
    await waitForStableHeight(page, page.locator(DEFAULT_FILES_BODY));

    const afterInset = await page.evaluate(
      () => window.__dockOverlay?.inset() ?? 0,
    );
    expect(afterInset).toBeGreaterThan(beforeInset + 20);
  });

  test.describe("phone short-landscape 667x375", () => {
    test.use({ viewport: { width: 667, height: 375 }, deviceScaleFactor: 1 });

    test("short-landscape room strip still makes room when a list opens", async ({
      page,
    }) => {
      const query = new URLSearchParams({
        working: "agents",
        agents: "11",
        chips: "many",
        view: "bots",
        chat: "bot",
        preset: "compact",
        theme: "light",
        doing: "thinking",
      });
      await page.goto(`${fixture("chat-lower-dock-row")}?${query.toString()}`);
      await page.waitForFunction(() => window.__lowerDock?.ready === true);
      await expect(page.locator(COMPOSER)).toBeVisible();
      await nextFrames(page, 4);

      const stripHasBox = await page.evaluate(() => {
        const strip = document.querySelector("[data-chat-dock-room-strip]");
        return strip !== null && strip.getClientRects().length > 0;
      });
      expect(stripHasBox).toBe(true);

      const beforePadding = await page.evaluate(() => {
        const transcript = document.querySelector<HTMLElement>(
          '[data-testid="lower-dock-transcript"]',
        );
        return transcript === null
          ? 0
          : Number.parseFloat(getComputedStyle(transcript).paddingBottom);
      });

      const chipPoint = await centreOf(page.locator(PHONE_CHIP_BUTTON));
      await page.mouse.click(chipPoint.x, chipPoint.y);
      await waitForStableHeight(page, page.locator(WORKER_LIST));

      const afterPadding = await page.evaluate(() => {
        const transcript = document.querySelector<HTMLElement>(
          '[data-testid="lower-dock-transcript"]',
        );
        return transcript === null
          ? 0
          : Number.parseFloat(getComputedStyle(transcript).paddingBottom);
      });
      expect(afterPadding).toBeGreaterThan(beforePadding + 20);
    });
  });
});

interface GutterStrip {
  readonly side: "left" | "right";
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

async function readGutterStrips(page: Page): Promise<GutterStrip[]> {
  return page.evaluate(
    ([scrollerSel, frameSel, chipRowSel, composerSel]) => {
      const scroller = document.querySelector<HTMLElement>(scrollerSel);
      const frame = document.querySelector<HTMLElement>(frameSel);
      const chipRow = document.querySelector<HTMLElement>(chipRowSel);
      const composer = document.querySelector<HTMLElement>(composerSel);
      if (
        scroller === null ||
        frame === null ||
        chipRow === null ||
        composer === null
      ) {
        return [];
      }
      const column =
        scroller.querySelector<HTMLElement>(".chat-transcript-column") ??
        scroller.querySelector<HTMLElement>("[data-message-id]");
      if (column === null) return [];

      const colRect = column.getBoundingClientRect();
      const frameRect = frame.getBoundingClientRect();
      const lineRect = chipRow.getBoundingClientRect();
      const composerRect = composer.getBoundingClientRect();

      const y = Math.max(0, Math.floor(lineRect.top));
      const height = Math.ceil(composerRect.top) - y;
      if (height < 1) return [];

      const strips: GutterStrip[] = [];
      const leftX = Math.max(0, Math.floor(colRect.left));
      const leftWidth =
        Math.floor(Math.min(frameRect.left, lineRect.left)) - leftX;
      if (leftWidth >= 1) {
        strips.push({ side: "left", x: leftX, y, width: leftWidth, height });
      }
      const rightX = Math.ceil(Math.max(frameRect.right, lineRect.right));
      const rightWidth = Math.ceil(colRect.right) - rightX;
      if (rightWidth >= 1) {
        strips.push({ side: "right", x: rightX, y, width: rightWidth, height });
      }
      return strips;
    },
    [
      SCROLLER,
      '[data-testid="chat-dock-frame"]',
      '[data-testid="chat-dock-chip-row"]',
      COMPOSER,
    ] as const,
  );
}

async function assertDockInnerFill(
  page: Page,
  view: "bots" | "detailed",
): Promise<void> {
  const bg = await page.evaluate(() => {
    const inner = document.querySelector<HTMLElement>(
      '[data-testid="chat-lower-dock"] > div',
    );
    return inner === null ? null : getComputedStyle(inner).backgroundColor;
  });
  expect(bg).not.toBeNull();
  const transparent = bg === "rgba(0, 0, 0, 0)" || bg === "transparent";
  expect(transparent).toBe(view === "bots");
}

async function assertGutterHidesTranscript(page: Page): Promise<void> {
  const strips = await readGutterStrips(page);
  const leftStrip = strips.find((strip) => strip.side === "left");
  expect(leftStrip).toBeDefined();
  if (leftStrip !== undefined) {
    expect(leftStrip.width).toBeGreaterThanOrEqual(2);
  }
  for (const strip of strips) {
    const clip = {
      x: strip.x,
      y: strip.y,
      width: strip.width,
      height: strip.height,
    };
    const visibleShot = await page.screenshot({ clip, animations: "disabled" });
    await page.evaluate((selector) => {
      const el = document.querySelector<HTMLElement>(selector);
      if (el !== null) el.style.visibility = "hidden";
    }, SCROLLER);
    await nextFrames(page, 2);
    const hiddenShot = await page.screenshot({ clip, animations: "disabled" });
    await page.evaluate((selector) => {
      const el = document.querySelector<HTMLElement>(selector);
      if (el !== null) el.style.visibility = "";
    }, SCROLLER);
    await nextFrames(page, 2);
    expect(
      visibleShot.equals(hiddenShot),
      `transcript pixels showed through ${strip.side} gutter (${String(strip.width)}x${String(strip.height)})`,
    ).toBe(true);
  }
}

test.describe("no transcript pixels show in the gutters beside an open list", () => {
  for (const view of ["bots", "detailed"] as const) {
    test(`desktop 1000x700 (${view} view): workers-11 and files changed mask the gutters`, async ({
      page,
    }) => {
      await openFollowOverlay(
        page,
        view === "bots" ? { workers: "11", courier: "1" } : { workers: "11" },
      );
      await assertDockInnerFill(page, view);

      await page.locator(WORKERS_CHIP).click();
      await waitForStableHeight(page, page.locator(WORKER_LIST));
      await assertGutterHidesTranscript(page);

      await page.locator(FILES_CHIP).click();
      await waitForStableHeight(page, page.locator(ATTACHED_PANEL));
      await assertGutterHidesTranscript(page);
    });
  }

  test.describe("phone 390x844", () => {
    test.use({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 1 });

    for (const view of ["bots", "detailed"] as const) {
      test(`phone 390x844 (${view} view): workers-11 and files changed mask the gutters`, async ({
        page,
      }) => {
        await openFollowOverlay(
          page,
          view === "bots" ? { workers: "11", courier: "1" } : { workers: "11" },
        );
        await assertDockInnerFill(page, view);

        await page.locator(PHONE_CHIP_BUTTON).click();
        await expect(page.locator(SWITCHER)).toBeVisible();
        await waitForStableHeight(page, page.locator(WORKER_LIST));
        await assertGutterHidesTranscript(page);

        await page
          .locator(SWITCHER)
          .getByRole("tab", { name: /files/i })
          .click();
        await waitForStableHeight(page, page.locator(ATTACHED_PANEL));
        await assertGutterHidesTranscript(page);
      });
    }
  });
});

test.describe("scroll budget and approval padding stay fixed while a list opens", () => {
  test.use({ viewport: { width: 1000, height: 800 }, deviceScaleFactor: 1 });

  test("14 queued messages: opening and closing Todo keeps queue height and transcript inset unchanged", async ({
    page,
  }) => {
    const query = new URLSearchParams({
      working: "agents",
      agents: "3",
      chips: "many",
      view: "bots",
      chat: "bot",
      preset: "compact",
      theme: "light",
      doing: "thinking",
      queueCount: "14",
    });
    await page.goto(`${fixture("chat-lower-dock-row")}?${query.toString()}`);
    await page.waitForFunction(() => window.__lowerDock?.ready === true);
    await expect(page.locator(COMPOSER)).toBeVisible();
    const queueList = page.locator('[data-testid="queued-message-list"]');
    await expect(queueList).toBeVisible();
    await nextFrames(page, 6);

    const readState = async () =>
      page.evaluate(() => {
        const queue = document.querySelector<HTMLElement>(
          '[data-testid="queued-message-list"]',
        );
        const transcript = document.querySelector<HTMLElement>(
          '[data-testid="lower-dock-transcript"]',
        );
        return {
          queueHeight: queue?.getBoundingClientRect().height ?? 0,
          inset:
            transcript === null
              ? 0
              : Number.parseFloat(getComputedStyle(transcript).paddingBottom),
        };
      });

    const before = await readState();
    expect(before.queueHeight).toBeGreaterThan(250);
    expect(before.inset).toBeGreaterThan(before.queueHeight);

    await page.locator(TODO_CHIP).click();
    await waitForStableHeight(page, page.locator(ATTACHED_PANEL));
    const whileOpen = await readState();
    expect(whileOpen.queueHeight).toBe(before.queueHeight);
    expect(whileOpen.inset).toBe(before.inset);

    await page.locator(TODO_CHIP).click();
    await expect(page.locator(ATTACHED_SLOT)).toHaveCount(0);
    await nextFrames(page, 4);
    const afterClose = await readState();
    expect(afterClose.queueHeight).toBe(before.queueHeight);
    expect(afterClose.inset).toBe(before.inset);
  });

  test("pending approval with no queue: opening Todo or Files changed keeps approval bottom padding", async ({
    page,
  }) => {
    const query = new URLSearchParams({
      working: "none",
      agents: "0",
      chips: "many",
      view: "detailed",
      chat: "agent",
      preset: "compact",
      theme: "light",
      approval: "1",
    });
    await page.goto(`${fixture("chat-lower-dock-row")}?${query.toString()}`);
    await page.waitForFunction(() => window.__lowerDock?.ready === true);
    await expect(page.locator(COMPOSER)).toBeVisible();
    await expect(page.getByText("Run filler check")).toBeVisible();
    await nextFrames(page, 6);

    const readApprovalPadding = async () =>
      page.evaluate(() => {
        const overlay = document.querySelector<HTMLElement>(
          "[data-chat-lower-surfaces-overlay]",
        );
        if (overlay === null) return 0;
        const shells = Array.from(
          overlay.querySelectorAll<HTMLElement>(
            ".pointer-events-none.px-4 > .bg-canvas",
          ),
        );
        const approvalShell = shells.find((el) =>
          el.textContent.includes("Run filler check"),
        );
        return approvalShell === undefined
          ? 0
          : Number.parseFloat(getComputedStyle(approvalShell).paddingBottom);
      });

    const beforePadding = await readApprovalPadding();
    expect(beforePadding).toBeGreaterThan(0);

    await page.locator(TODO_CHIP).click();
    await waitForStableHeight(page, page.locator(ATTACHED_PANEL));
    expect(await readApprovalPadding()).toBe(beforePadding);

    await page.locator(FILES_CHIP).click();
    await waitForStableHeight(page, page.locator(ATTACHED_PANEL));
    expect(await readApprovalPadding()).toBe(beforePadding);
  });
});

test.describe("primary press rules: right-click, keyboard reopen, stopped clicks, and standalone desktop row", () => {
  test("right-click outside does not cancel the next keyboard chip switch or reopen", async ({
    page,
  }) => {
    await openFollowOverlay(page, { workers: "11" });

    // Open Workers, right-click in transcript, dismiss context menu, then Enter on Todo chip.
    await page.locator(WORKERS_CHIP).click();
    await waitForStableHeight(page, page.locator(WORKER_LIST));

    const scrollerBox = await page.locator(SCROLLER).boundingBox();
    if (scrollerBox === null) throw new Error("scroller missing box");
    await page.mouse.click(scrollerBox.x + 120, scrollerBox.y + 40, {
      button: "right",
    });
    await page.keyboard.press("Escape");

    await page.locator(TODO_CHIP).focus();
    await page.keyboard.press("Enter");
    await expect(page.locator(ATTACHED_PANEL)).toBeVisible();

    // Reopen Workers, close with Escape, then Enter on Workers chip: stays open.
    await page.locator(WORKERS_CHIP).click();
    await expect(page.locator(WORKER_LIST)).toBeVisible();
    await page.locator(`${WORKER_LIST} button`).first().focus();
    await page.keyboard.press("Escape");
    await expect(page.locator(WORKER_LIST)).toHaveCount(0);
    await expect(page.locator(WORKERS_CHIP)).toBeFocused();

    await page.keyboard.press("Enter");
    await expect(page.locator(WORKER_LIST)).toBeVisible();
  });

  test("an outside control calling stopPropagation closes the open list and runs its handler once", async ({
    page,
  }) => {
    await openFollowOverlay(page, { workers: "11", stoppedControl: "1" });
    await page.locator(WORKERS_CHIP).click();
    await waitForStableHeight(page, page.locator(WORKER_LIST));

    const stoppedControl = page.locator(
      '[data-testid="stopped-outside-control"]',
    );
    await expect(stoppedControl).toBeVisible();
    await stoppedControl.click();

    await expect(page.locator(WORKER_LIST)).toHaveCount(0);
    await expect(stoppedControl).toHaveAttribute("data-click-count", "1");
  });

  test("standalone desktop worker row closes on outside click and keeps the transcript inset unchanged", async ({
    page,
  }) => {
    const query = new URLSearchParams({
      standaloneRow: "1",
      working: "agents",
      agents: "3",
      chips: "many",
      view: "bots",
      chat: "bot",
      preset: "compact",
      theme: "light",
      doing: "thinking",
    });
    await page.goto(`${fixture("chat-lower-dock-row")}?${query.toString()}`);
    await page.waitForFunction(() => window.__lowerDock?.ready === true);
    const fallback = page.locator('[data-testid="keyboard-row-fallback"]');
    await expect(fallback).toBeVisible();
    await nextFrames(page, 4);

    const readPadding = async () =>
      page.evaluate(() => {
        const transcript = document.querySelector<HTMLElement>(
          '[data-testid="lower-dock-transcript"]',
        );
        return transcript === null
          ? 0
          : Number.parseFloat(getComputedStyle(transcript).paddingBottom);
      });

    const beforePadding = await readPadding();
    expect(beforePadding).toBeGreaterThan(0);

    await fallback.locator(WORKERS_CHIP).click();
    await waitForStableHeight(page, fallback.locator(WORKER_LIST));
    expect(await readPadding()).toBe(beforePadding);

    // Click in the transcript above the standalone row.
    const transcriptBox = await page
      .locator('[data-testid="lower-dock-transcript"]')
      .boundingBox();
    if (transcriptBox === null) throw new Error("transcript missing box");
    await page.mouse.click(transcriptBox.x + 120, transcriptBox.y + 32);
    await expect(fallback.locator(WORKER_LIST)).toHaveCount(0);
  });

  test.describe("phone keyboard row keeps its list open on an outside tap", () => {
    test.use({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 1 });

    test("phone keyboard row stays open when tapping outside", async ({
      page,
    }) => {
      const query = new URLSearchParams({
        keyboardRow: "1",
        working: "agents",
        agents: "3",
        chips: "many",
        view: "bots",
        chat: "bot",
        preset: "compact",
        theme: "light",
        doing: "thinking",
      });
      await page.goto(`${fixture("chat-lower-dock-row")}?${query.toString()}`);
      await page.waitForFunction(() => window.__lowerDock?.ready === true);
      const fallback = page.locator('[data-testid="keyboard-row-fallback"]');
      await expect(fallback).toBeVisible();
      await nextFrames(page, 4);

      await fallback.locator(PHONE_CHIP_BUTTON).click();
      await waitForStableHeight(page, fallback.locator(WORKER_LIST));

      await page.mouse.click(120, 320);
      await nextFrames(page, 4);
      await expect(fallback.locator(WORKER_LIST)).toBeVisible();
    });
  });
});

test.describe("minimap rail stays below an open chip list", () => {
  test.use({ viewport: { width: 1000, height: 960 }, deviceScaleFactor: 1 });

  for (const side of ["right", "left"] as const) {
    test(`pane 600x600 (${side} rail): overlap clicks reach the list or bare ground without focusing the rail`, async ({
      page,
    }) => {
      await openFollowOverlay(page, {
        workers: "11",
        minimap: side,
        paneWidth: "600",
        paneHeight: "600",
        seedTurns: "60",
      });
      const hitStrip = page.locator(
        '[data-testid="chat-turn-minimap-hit-strip"]',
      );
      await expect(hitStrip).toBeVisible();

      const readColumnWidth = async () =>
        page.evaluate((scrollerSel) => {
          const col = document.querySelector<HTMLElement>(
            `${scrollerSel} .chat-transcript-column`,
          );
          return col?.getBoundingClientRect().width ?? 0;
        }, SCROLLER);

      const widthBefore = await readColumnWidth();
      expect(widthBefore).toBeGreaterThan(200);
      const railBoxBefore = await hitStrip.boundingBox();
      const scrollerBoxBefore = await page.locator(SCROLLER).boundingBox();
      if (railBoxBefore === null || scrollerBoxBefore === null) {
        throw new Error("missing rail or scroller box before open");
      }

      await page.locator(WORKERS_CHIP).click();
      await waitForStableHeight(page, page.locator(WORKER_LIST));

      expect(await readColumnWidth()).toBe(widthBefore);

      const hits = await page.evaluate((railSide) => {
        type Box = { left: number; right: number; top: number; bottom: number };
        type Sample = {
          x: number;
          y: number;
          kind: "list" | "ground" | "other";
          insideRail: boolean;
          insideDock: boolean;
        };
        const rail = document.querySelector<HTMLElement>(
          '[data-testid="chat-turn-minimap-hit-strip"]',
        );
        const dock = document.querySelector<HTMLElement>(
          '[data-testid="chat-lower-dock"]',
        );
        const list = document.querySelector<HTMLElement>(
          '[data-worker-list="working"]',
        );
        if (rail === null || dock === null || list === null) {
          return null;
        }
        const boxOf = (element: Element): Box => {
          const rect = element.getBoundingClientRect();
          return {
            left: rect.left,
            right: rect.right,
            top: rect.top,
            bottom: rect.bottom,
          };
        };
        const intersection = (first: Box, second: Box): Box | null => {
          const box = {
            left: Math.max(first.left, second.left),
            right: Math.min(first.right, second.right),
            top: Math.max(first.top, second.top),
            bottom: Math.min(first.bottom, second.bottom),
          };
          if (box.right <= box.left || box.bottom <= box.top) return null;
          return box;
        };
        const addGrid = (
          points: Array<{ x: number; y: number }>,
          box: Box,
          xFactors: number[],
        ): void => {
          for (const xFactor of xFactors) {
            for (const yFactor of [0.1, 0.3, 0.5, 0.7, 0.9]) {
              points.push({
                x: Math.round(box.left + (box.right - box.left) * xFactor),
                y: Math.round(box.top + (box.bottom - box.top) * yFactor),
              });
            }
          }
        };
        const classifyPoint = (
          point: { x: number; y: number },
          railBox: Box,
          dock: HTMLElement,
          list: HTMLElement,
        ): Sample | null => {
          const target = document.elementFromPoint(point.x, point.y);
          if (target === null || !dock.contains(target)) return null;
          const interactiveTarget =
            target.closest("button, [data-testid='courier-worker-row']") !==
            null;
          if (interactiveTarget) return null;
          let kind: Sample["kind"] = "other";
          if (list.contains(target)) kind = "list";
          else if (target.hasAttribute("data-chat-dock-ground"))
            kind = "ground";
          return {
            ...point,
            kind,
            insideRail:
              point.x >= railBox.left &&
              point.x <= railBox.right &&
              point.y >= railBox.top &&
              point.y <= railBox.bottom,
            insideDock: dock.contains(target),
          };
        };

        const railBox = boxOf(rail);
        const dockBox = boxOf(dock);
        const dockOverlap = intersection(railBox, dockBox);
        if (dockOverlap === null) {
          return {
            overlap: false,
            railBox,
            dockBox,
            samples: [],
          };
        }
        const listOverlap = intersection(dockOverlap, boxOf(list));
        const candidates: Array<{ x: number; y: number }> = [];
        if (listOverlap !== null) {
          addGrid(
            candidates,
            listOverlap,
            railSide === "left" ? [0.05, 0.2, 0.5] : [0.5, 0.8, 0.95],
          );
        }
        addGrid(candidates, dockOverlap, [0.2, 0.5, 0.8]);
        const samples: Sample[] = [];
        for (const point of candidates) {
          const sample = classifyPoint(point, railBox, dock, list);
          if (sample === null) continue;
          if (samples.some((existing) => existing.kind === sample.kind))
            continue;
          samples.push(sample);
        }
        return {
          overlap: true,
          railBox,
          dockBox,
          samples,
        };
      }, side);
      if (hits === null) {
        throw new Error("missing minimap hit strip or dock surface");
      }
      if (!hits.overlap) {
        throw new Error(
          `minimap hit strip and dock do not overlap (${side}): rail=${JSON.stringify(hits.railBox)}, dock=${JSON.stringify(hits.dockBox)}`,
        );
      }
      if (hits.samples.length === 0) {
        throw new Error(
          `no usable dock hit in minimap/dock overlap (${side}): rail=${JSON.stringify(hits.railBox)}, dock=${JSON.stringify(hits.dockBox)}`,
        );
      }
      for (const sample of hits.samples) {
        expect(sample.insideRail).toBe(true);
        expect(sample.insideDock).toBe(true);
        if (sample.kind === "list") {
          await page.mouse.click(sample.x, sample.y);
          await nextFrames(page, 4);
          await expect(page.locator(WORKER_LIST)).toBeVisible();
        } else if (sample.kind === "ground") {
          const counterReady = await page.evaluate(({ x, y }) => {
            const hit = document.elementFromPoint(x, y);
            if (
              !(hit instanceof HTMLElement) ||
              !hit.hasAttribute("data-chat-dock-ground")
            ) {
              return false;
            }
            const ground = hit;
            ground.setAttribute("data-minimap-ground-click-count", "0");
            const controller = new AbortController();
            ground.addEventListener(
              "click",
              () => {
                const count = Number(
                  ground.getAttribute("data-minimap-ground-click-count") ?? "0",
                );
                ground.setAttribute(
                  "data-minimap-ground-click-count",
                  String(count + 1),
                );
              },
              { signal: controller.signal },
            );
            window.__minimapGroundCounter = controller;
            return true;
          }, sample);
          expect(counterReady).toBe(true);
          await page.mouse.click(sample.x, sample.y);
          await nextFrames(page, 4);
          await expect(page.locator(WORKER_LIST)).toHaveCount(0);
          await expect(
            page.locator("[data-minimap-ground-click-count]"),
          ).toHaveAttribute("data-minimap-ground-click-count", "1");
          await page.evaluate(() => {
            window.__minimapGroundCounter?.abort();
            delete window.__minimapGroundCounter;
          });
          await page.locator(WORKERS_CHIP).click();
          await waitForStableHeight(page, page.locator(WORKER_LIST));
        } else {
          await page.mouse.click(sample.x, sample.y);
          await nextFrames(page, 4);
          await expect(page.locator(WORKER_LIST)).toBeVisible();
        }
        await expect(hitStrip).not.toBeFocused();
      }

      // Close and verify the rail and scroller are in place on the very next frame.
      await page.locator(WORKERS_CHIP).click();
      await nextFrames(page, 1);
      const railBoxAfter = await hitStrip.boundingBox();
      const scrollerBoxAfter = await page.locator(SCROLLER).boundingBox();
      expect(railBoxAfter).toEqual(railBoxBefore);
      expect(scrollerBoxAfter).toEqual(scrollerBoxBefore);
    });
  }
});

test.describe("dock bare margin dismissal and scrollbar drag while a list is open", () => {
  test("a press on an outside control's thick right border closes Workers and reaches the control once", async ({
    page,
  }) => {
    await openFollowOverlay(page, {
      workers: "11",
      stoppedControl: "1",
    });
    await page.locator(WORKERS_CHIP).click();
    await waitForStableHeight(page, page.locator(WORKER_LIST));

    const control = page.locator('[data-testid="stopped-outside-control"]');
    await expect(control).toBeVisible();
    const borderPoint = await control.evaluate((element) => {
      const rect = element.getBoundingClientRect();
      const borderWidth = Number.parseFloat(
        getComputedStyle(element).borderRightWidth,
      );
      return {
        x: Math.round(rect.right - borderWidth / 2),
        y: Math.round(rect.top + rect.height / 2),
        borderWidth,
        scrollable:
          element.scrollWidth > element.clientWidth ||
          element.scrollHeight > element.clientHeight,
      };
    });
    expect(borderPoint.borderWidth).toBeGreaterThan(4);
    expect(borderPoint.scrollable).toBe(false);

    await page.mouse.click(borderPoint.x, borderPoint.y);
    await expect(page.locator(WORKER_LIST)).toHaveCount(0);
    await expect(control).toHaveAttribute("data-click-count", "1");
  });

  test("a transcript press that travels away and returns before release leaves Workers open", async ({
    page,
  }) => {
    await openFollowOverlay(page, { workers: "11" });
    await page.locator(WORKERS_CHIP).click();
    await waitForStableHeight(page, page.locator(WORKER_LIST));

    const point = await page.evaluate(
      ([scrollerSelector, listSelector]) => {
        const scroller = document.querySelector<HTMLElement>(scrollerSelector);
        const chipRow = document.querySelector<HTMLElement>(
          '[data-testid="chat-dock-chip-row"]',
        );
        if (scroller === null) return null;
        const box = scroller.getBoundingClientRect();
        if (chipRow === null) return null;
        const lineTop = chipRow.getBoundingClientRect().top;
        const x = Math.round(box.left + 120);
        const y = Math.round(lineTop - 24);
        const target = document.elementFromPoint(x, y);
        if (
          target === null ||
          y <= box.top ||
          !scroller.contains(target) ||
          target.closest("[data-chat-lower-surfaces-overlay]") !== null ||
          target.closest(listSelector) !== null
        ) {
          return null;
        }
        const clickTarget = target;
        clickTarget.setAttribute("data-returning-drag-click-count", "0");
        clickTarget.addEventListener(
          "click",
          () => {
            const previous = Number(
              clickTarget.getAttribute("data-returning-drag-click-count") ??
                "0",
            );
            clickTarget.setAttribute(
              "data-returning-drag-click-count",
              String(previous + 1),
            );
          },
          { once: true },
        );
        return { x, y };
      },
      [SCROLLER, WORKER_LIST] as const,
    );
    if (point === null) {
      throw new Error("no transcript point outside the open dock list");
    }

    await page.mouse.move(point.x, point.y);
    await page.mouse.down();
    await page.mouse.move(point.x + 24, point.y + 8, { steps: 3 });
    await page.mouse.move(point.x, point.y, { steps: 3 });
    await page.mouse.up();

    await expect(
      page.locator("[data-returning-drag-click-count]"),
    ).toHaveAttribute("data-returning-drag-click-count", "1");
    await expect(page.locator(WORKER_LIST)).toBeVisible();
  });

  test("a press on the detailed dock's centered bare top ground closes Workers once", async ({
    page,
  }) => {
    await openLowerDockFixture(page, { view: "detailed" });
    await page.locator(WORKERS_CHIP).click();
    await waitForStableHeight(page, page.locator(WORKER_LIST));
    await waitForStableBoxAcrossFrames(page.locator(WORKER_LIST));

    const point = await page.evaluate(
      ([dockSelector, chipRowSelector, frameSelector, listSelector]) => {
        const dock = document.querySelector<HTMLElement>(dockSelector);
        if (dock === null) return null;
        const ground = dock.querySelector<HTMLElement>(
          ":scope > [data-chat-dock-ground]",
        );
        const chipRow = dock.querySelector<HTMLElement>(chipRowSelector);
        const frame = dock.querySelector<HTMLElement>(frameSelector);
        if (ground === null || chipRow === null || frame === null) return null;
        const groundBox = ground.getBoundingClientRect();
        const chipRowBox = chipRow.getBoundingClientRect();
        const x = Math.round(groundBox.left + groundBox.width / 2);
        const y = Math.round(
          groundBox.top + (chipRowBox.top - groundBox.top) / 2,
        );
        const hit = document.elementFromPoint(x, y);
        if (
          hit === null ||
          !ground.contains(hit) ||
          !hit.hasAttribute("data-chat-dock-ground") ||
          hit.closest(chipRowSelector) !== null ||
          frame.contains(hit) ||
          hit.closest(listSelector) !== null ||
          y >= chipRowBox.top
        ) {
          return null;
        }
        return { x, y };
      },
      [
        '[data-testid="chat-lower-dock"]',
        CHIP_ROW,
        '[data-testid="chat-dock-frame"]',
        WORKER_LIST,
      ] as const,
    );
    if (point === null) {
      throw new Error("no bare point in the centered dock top spacing");
    }

    const ground = page.locator(
      '[data-testid="chat-lower-dock"] > div[data-chat-dock-ground]',
    );
    await ground.evaluate((element) => {
      element.dataset.groundPressCount = "0";
      element.onclick = () => {
        element.dataset.groundPressCount = String(
          Number(element.dataset.groundPressCount) + 1,
        );
      };
    });
    try {
      await page.mouse.click(point.x, point.y);
      await expect(page.locator(WORKER_LIST)).toHaveCount(0);
      await expect(ground).toHaveAttribute("data-ground-press-count", "1");
    } finally {
      await ground.evaluate((element) => {
        element.onclick = null;
      });
    }
  });

  test("clicking the dock bare margin left or right of the open list closes it once", async ({
    page,
  }) => {
    await openFollowOverlay(page, { workers: "11" });

    for (const side of ["left", "right"] as const) {
      await page.locator(WORKERS_CHIP).click();
      await waitForStableHeight(page, page.locator(WORKER_LIST));

      const point = await page.evaluate((marginSide) => {
        const pane = document.querySelector<HTMLElement>("[data-chat-pane]");
        const frame = document.querySelector<HTMLElement>(
          '[data-testid="chat-dock-frame"]',
        );
        if (pane === null || frame === null) return null;
        const paneRect = pane.getBoundingClientRect();
        const frameRect = frame.getBoundingClientRect();
        const x =
          marginSide === "left"
            ? Math.round((paneRect.left + frameRect.left) / 2)
            : Math.round((frameRect.right + paneRect.right - 20) / 2);
        const y = Math.round(frameRect.top + frameRect.height / 2);
        return { x, y };
      }, side);
      if (point === null) {
        throw new Error(`missing pane or frame box for ${side} bare margin`);
      }

      await page.mouse.click(point.x, point.y);
      await expect(page.locator(WORKER_LIST)).toHaveCount(0);
    }
  });

  test("dragging the transcript scrollbar while a list is open scrolls, keeps the list open, and leaves no stuck drag", async ({
    page,
  }) => {
    await openFollowOverlay(page, { workers: "11" });
    await scrollUpAsReader(page);
    await page.locator(WORKERS_CHIP).click();
    await waitForStableHeight(page, page.locator(WORKER_LIST));

    const scrollerBox = await page.locator(SCROLLER).boundingBox();
    if (scrollerBox === null) throw new Error("scroller missing box");
    const scrollBefore = await page.evaluate(
      (sel) => document.querySelector<HTMLElement>(sel)?.scrollTop ?? 0,
      SCROLLER,
    );

    const trackX = Math.floor(scrollerBox.x + scrollerBox.width - 4);
    const startY = Math.round(scrollerBox.y + 80);
    const endY = Math.round(scrollerBox.y + scrollerBox.height - 80);
    await page.mouse.move(trackX, startY);
    await page.mouse.down();
    await page.mouse.move(trackX, endY, { steps: 6 });
    await page.mouse.up();
    await nextFrames(page, 4);

    await expect(page.locator(WORKER_LIST)).toBeVisible();
    const scrollAfterDrag = await page.evaluate(
      (sel) => document.querySelector<HTMLElement>(sel)?.scrollTop ?? 0,
      SCROLLER,
    );
    expect(scrollAfterDrag).not.toBe(scrollBefore);

    // Moving the mouse after release must not keep scrolling.
    await page.mouse.move(trackX, startY, { steps: 4 });
    await nextFrames(page, 4);
    const scrollAfterMove = await page.evaluate(
      (sel) => document.querySelector<HTMLElement>(sel)?.scrollTop ?? 0,
      SCROLLER,
    );
    expect(scrollAfterMove).toBe(scrollAfterDrag);
  });

  test("text-selection drag starting and ending in the transcript outside the dock leaves the list open", async ({
    page,
  }) => {
    await openFollowOverlay(page, { workers: "11" });
    await page.locator(WORKERS_CHIP).click();
    await waitForStableHeight(page, page.locator(WORKER_LIST));

    const dragBand = await page.evaluate(
      ([scrollerSel, chipRowSel]) => {
        const scroller = document.querySelector<HTMLElement>(scrollerSel);
        const chipRow = document.querySelector<HTMLElement>(chipRowSel);
        if (scroller === null || chipRow === null) return null;
        const scrollerRect = scroller.getBoundingClientRect();
        const y = Math.round(
          Math.max(
            scrollerRect.top + 24,
            chipRow.getBoundingClientRect().top - 40,
          ),
        );
        return {
          startX: Math.round(scrollerRect.left + 120),
          endX: Math.round(scrollerRect.left + 260),
          y,
        };
      },
      [SCROLLER, '[data-testid="chat-dock-chip-row"]'] as const,
    );
    if (dragBand === null) {
      throw new Error("missing transcript band above open list");
    }

    await page.mouse.move(dragBand.startX, dragBand.y);
    await page.mouse.down();
    await page.mouse.move(dragBand.endX, dragBand.y, { steps: 6 });
    await page.mouse.up();
    await nextFrames(page, 4);

    await expect(page.locator(WORKER_LIST)).toBeVisible();
  });
});

test.describe("layering: dialogs and tooltips paint above the z-50 dock", () => {
  // The dock-frame right-click menu needs the layout editor, the composer's
  // model picker/popovers need host catalog handlers, and the selection quote
  // button needs QuoteSinkContext; none of those are mounted in
  // `chat-send-follow`, so this checks the real portalled layers it can open.
  test("dialog and worker tooltip sit above an open list", async ({ page }) => {
    await openFollowOverlay(page, { workers: "11" });

    // 1. Dialog (Undo all confirmation) above Files changed list
    await page.locator(FILES_CHIP).click();
    await waitForStableHeight(page, page.locator(ATTACHED_PANEL));
    await waitForStableBoxAcrossFrames(page.locator(ATTACHED_SLOT));
    await page.locator('[data-testid="accumulated-undo-all"]').click();
    const dialog = page.locator('[data-testid="undo-all-dialog"]');
    await expect(dialog).toBeVisible();

    const cancelBtn = page.locator('[data-testid="undo-all-cancel"]');
    const cancelPoint = await centreOf(cancelBtn);
    const dialogHit = await page.evaluate(
      ([x, y]) => {
        const dlg = document.querySelector('[data-testid="undo-all-dialog"]');
        const hit = document.elementFromPoint(x, y);
        return dlg !== null && hit !== null && dlg.contains(hit);
      },
      [cancelPoint.x, cancelPoint.y] as const,
    );
    expect(dialogHit).toBe(true);
    await page.mouse.click(cancelPoint.x, cancelPoint.y);
    await expect(dialog).toHaveCount(0);

    // 2. Tooltip shown from inside the Workers list paints in a body portal at >= z-50
    await page.locator(WORKERS_CHIP).click();
    await waitForStableHeight(page, page.locator(WORKER_LIST));
    await waitForStableBoxAcrossFrames(page.locator(WORKER_LIST));
    const workerTitle = page
      .locator(`${WORKER_LIST} [data-testid="courier-worker-row"] button`)
      .first();
    await page.locator(WORKERS_CHIP).focus();
    for (let tabCount = 0; tabCount < 32; tabCount += 1) {
      await page.keyboard.press("Tab");
      if (
        await workerTitle.evaluate(
          (element) => element === document.activeElement,
        )
      ) {
        break;
      }
    }
    await expect(workerTitle).toBeFocused();
    const tooltip = page.locator('[data-slot="tooltip-content"]').first();
    await expect(tooltip).toBeVisible();
    const tooltipAbove = await page.evaluate(() => {
      const tip = document.querySelector<HTMLElement>(
        '[data-slot="tooltip-content"]',
      );
      const root = document.querySelector("#root");
      if (tip === null || root === null) return false;
      const inBodyOutsideRoot = !root.contains(tip);
      const z = Number.parseInt(getComputedStyle(tip).zIndex, 10);
      return inBodyOutsideRoot && !Number.isNaN(z) && z >= 50;
    });
    expect(tooltipAbove).toBe(true);
  });
});

test.describe("floating view eye (#6185) with an open z-50 chip list", () => {
  test("tall pane: eye stays above the open list and receives a real click", async ({
    page,
  }) => {
    await openFollowOverlay(page, {
      workers: "11",
      courier: "1",
      bot: "Filler bot",
      eye: "1",
    });
    const eye = page.locator('[data-testid="courier-floating-eye"]');
    await expect(eye).toBeVisible();

    await page.locator(WORKERS_CHIP).click();
    await waitForStableHeight(page, page.locator(WORKER_LIST));

    await expect(eye).toBeVisible();
    const eyeBox = await eye.boundingBox();
    const dockBox = await page
      .locator("[data-chat-lower-surfaces-overlay]")
      .boundingBox();
    if (eyeBox === null || dockBox === null) {
      throw new Error("missing eye or dock overlay box");
    }
    expect(eyeBox.y + eyeBox.height).toBeLessThanOrEqual(dockBox.y);

    const eyePoint = await centreOf(eye);
    const hitsEye = await page.evaluate(
      ([x, y]) => {
        const el = document.querySelector(
          '[data-testid="courier-floating-eye"]',
        );
        const hit = document.elementFromPoint(x, y);
        return el !== null && hit !== null && el.contains(hit);
      },
      [eyePoint.x, eyePoint.y] as const,
    );
    expect(hitsEye).toBe(true);

    const eyeButton = eye.getByRole("button");
    const pressedBefore = await eyeButton.getAttribute("aria-pressed");
    await page.mouse.click(eyePoint.x, eyePoint.y);
    await expect(eyeButton).toHaveAttribute(
      "aria-pressed",
      pressedBefore === "true" ? "false" : "true",
    );
  });

  test.describe("short pane 1000x260", () => {
    test.use({ viewport: { width: 1000, height: 260 }, deviceScaleFactor: 1 });

    test("short pane: when the open list reaches the eye corner, clicking the eye resting spot never hits an eye under the list", async ({
      page,
    }) => {
      await openFollowOverlay(page, {
        workers: "11",
        courier: "1",
        bot: "Filler bot",
        eye: "1",
      });
      const eye = page.locator('[data-testid="courier-floating-eye"]');
      const eyeButton = eye.getByRole("button");
      await expect(eye).toBeVisible();
      const pressedBefore = await eyeButton.getAttribute("aria-pressed");
      const restingPoint = await centreOf(eye);

      await page.locator(WORKERS_CHIP).click();
      await waitForStableHeight(page, page.locator(WORKER_LIST));
      await nextFrames(page, 4);

      await expect(eye).toBeHidden();
      const state = await page.evaluate(
        ([x, y, scrollerSel]) => {
          const eyeEl = document.querySelector<HTMLElement>(
            '[data-testid="courier-floating-eye"]',
          );
          const dockEl = document.querySelector<HTMLElement>(
            "[data-chat-lower-surfaces-overlay]",
          );
          const scrollerEl = document.querySelector<HTMLElement>(scrollerSel);
          const hit = document.elementFromPoint(x, y);
          return {
            hitInEye: eyeEl !== null && hit !== null && eyeEl.contains(hit),
            hitInDockOrTranscript:
              hit !== null &&
              ((dockEl !== null && dockEl.contains(hit)) ||
                (scrollerEl !== null && scrollerEl.contains(hit))),
          };
        },
        [restingPoint.x, restingPoint.y, SCROLLER] as const,
      );

      expect(state.hitInEye).toBe(false);
      expect(state.hitInDockOrTranscript).toBe(true);

      await page.mouse.click(restingPoint.x, restingPoint.y);
      await nextFrames(page, 4);
      // Clicking the resting spot while covered must never toggle the eye,
      // even if closing the list makes the eye reappear afterwards.
      await expect(eyeButton).toHaveAttribute(
        "aria-pressed",
        pressedBefore ?? "false",
      );
    });
  });
});
