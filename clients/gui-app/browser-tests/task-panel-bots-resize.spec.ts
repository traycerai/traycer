import { expect, test, type Locator, type Page } from "@playwright/test";
import { fixture, nextFrames, wheelsDelivered } from "./support/fixtures.ts";

declare global {
  interface Window {
    __taskPanelResizeProbe?: {
      readonly ready: boolean;
      readonly widths: number[];
      frames?: ResizeFrameSample[];
      finished?: boolean;
    };
  }
}

interface ResizeFrameSample {
  readonly width: number;
  readonly intersectingChatId: string | null;
  readonly hitChatIds: ReadonlyArray<string | null>;
  readonly anchorIntersects: boolean;
  readonly anchorHeight: number | null;
  readonly anchorRelativeTop: number | null;
}

interface BottomScrollGeometry {
  readonly scrollTop: number;
  readonly maxScrollTop: number;
  readonly scrollHeight: number;
  readonly clientHeight: number;
  readonly anchorHeight: number;
  readonly anchorRelativeTop: number;
  readonly anchorIntersects: boolean;
}

test.use({ viewport: { width: 420, height: 560 }, deviceScaleFactor: 1 });

async function open(page: Page): Promise<Locator> {
  await page.goto(fixture("task-panel-bots-resize"));
  const scrollport = page.getByTestId("task-panel-bots-scrollport");
  await expect(
    page.getByTestId("task-panel-archived-bot-row").first(),
  ).toBeVisible();
  await nextFrames(page, 2);
  return scrollport;
}

async function scrollToBot(
  page: Page,
  scrollport: Locator,
  index: number,
): Promise<Locator> {
  const id = `task-panel-resize-archived-${String(index).padStart(3, "0")}`;
  const row = page.locator(
    `[data-testid="task-panel-archived-bot-row"][data-chat-id="${id}"]`,
  );
  const height = await scrollport.evaluate((element) => element.scrollHeight);
  for (let top = 0; top <= height; top += 360) {
    await scrollport.evaluate((element, nextTop) => {
      element.scrollTop = nextTop;
    }, top);
    await nextFrames(page, 1);
    if ((await row.count()) === 1) {
      const [scrollportBox, rowBox] = await Promise.all([
        scrollport.boundingBox(),
        row.boundingBox(),
      ]);
      if (
        scrollportBox !== null &&
        rowBox !== null &&
        rowBox.y + rowBox.height > scrollportBox.y &&
        rowBox.y < scrollportBox.y + scrollportBox.height
      )
        break;
    }
  }
  await expect(row).toHaveCount(1);
  await expect(row).toBeVisible();
  return row;
}

async function relativeTop(scrollport: Locator, row: Locator): Promise<number> {
  const boxes = await Promise.all([
    scrollport.boundingBox(),
    row.boundingBox(),
  ]);
  const [scrollportBox, rowBox] = boxes;
  if (scrollportBox === null || rowBox === null) {
    throw new Error("the scrollport or visible archived bot has no box");
  }
  return rowBox.y - scrollportBox.y;
}

async function alignBotAtClientTop(
  page: Page,
  scrollport: Locator,
  row: Locator,
): Promise<void> {
  const boxes = await Promise.all([
    scrollport.boundingBox(),
    row.boundingBox(),
    scrollport.evaluate((element) => element.clientTop),
  ]);
  const [scrollportBox, rowBox, clientTop] = boxes;
  if (scrollportBox === null || rowBox === null) {
    throw new Error("the scrollport or anchor bot has no box");
  }
  await scrollport.evaluate(
    (element, adjustment) => {
      element.scrollTop += adjustment;
    },
    rowBox.y - scrollportBox.y - clientTop + 0.25,
  );
  await nextFrames(page, 2);
}

interface TopEdgeRow {
  readonly chatId: string;
  readonly relativeTop: number;
}

async function archivedRowAtTopEdge(scrollport: Locator): Promise<TopEdgeRow> {
  const row = await scrollport.evaluate((element) => {
    const scrollportBox = element.getBoundingClientRect();
    const topEdge = scrollportBox.top + element.clientTop;
    const rows = Array.from(
      element.querySelectorAll<HTMLElement>(
        '[data-testid="task-panel-archived-bot-row"]',
      ),
    );
    const intersecting = rows.find((candidate) => {
      const box = candidate.getBoundingClientRect();
      return box.top <= topEdge && box.bottom > topEdge;
    });
    if (intersecting === undefined) return null;
    const box = intersecting.getBoundingClientRect();
    return {
      chatId: intersecting.dataset.chatId ?? "",
      relativeTop: box.top - scrollportBox.top,
    };
  });
  if (row === null || row.chatId.length === 0) {
    throw new Error("no archived bot intersects the scrollport's top edge");
  }
  return row;
}

async function widenAndObserveFrames(
  page: Page,
  scrollport: Locator,
  anchorChatId: string,
): Promise<ReadonlyArray<ResizeFrameSample>> {
  await scrollport.evaluate((element, chatId) => {
    const probe: {
      readonly ready: boolean;
      readonly widths: number[];
      frames: ResizeFrameSample[];
      finished: boolean;
    } = { ready: true, widths: [], frames: [], finished: false };
    window.__taskPanelResizeProbe = probe;
    let previousHeight: number | null = null;
    let previousRelativeTop: number | null = null;
    let stableFrames = 0;
    const visibleRow = (
      rows: ReadonlyArray<HTMLElement>,
      viewportTop: number,
      viewportBottom: number,
    ): HTMLElement | undefined =>
      rows.find((row) => {
        const rect = row.getBoundingClientRect();
        return rect.top < viewportBottom && rect.bottom > viewportTop;
      });
    const hitTargets = (
      row: HTMLElement | undefined,
      port: DOMRect,
      viewportTop: number,
      viewportBottom: number,
    ): ReadonlyArray<string | null> => {
      if (row === undefined) return [null, null, null];
      const rect = row.getBoundingClientRect();
      const visibleMidpoint =
        (Math.max(rect.top, viewportTop) +
          Math.min(rect.bottom, viewportBottom)) /
        2;
      return [0.2, 0.5, 0.8].map((portion) => {
        const x =
          port.left + element.clientLeft + element.clientWidth * portion;
        return (
          document
            .elementFromPoint(x, visibleMidpoint)
            ?.closest<HTMLElement>(
              '[data-testid="task-panel-archived-bot-row"]',
            )?.dataset.chatId ?? null
        );
      });
    };
    const frameSample = (): ResizeFrameSample => {
      const port = element.getBoundingClientRect();
      const viewportTop = port.top + element.clientTop;
      const viewportBottom = viewportTop + element.clientHeight;
      const rows = Array.from(
        element.querySelectorAll<HTMLElement>(
          '[data-testid="task-panel-archived-bot-row"]',
        ),
      );
      const intersecting = visibleRow(rows, viewportTop, viewportBottom);
      const anchor = rows.find((row) => row.dataset.chatId === chatId);
      const anchorRect = anchor?.getBoundingClientRect() ?? null;
      const anchorHeight = anchorRect?.height ?? null;
      const anchorRelativeTop =
        anchorRect === null ? null : anchorRect.top - port.top;
      return {
        width: port.width,
        intersectingChatId: intersecting?.dataset.chatId ?? null,
        hitChatIds: hitTargets(intersecting, port, viewportTop, viewportBottom),
        anchorIntersects:
          anchorRect !== null &&
          anchorRect.top < viewportBottom &&
          anchorRect.bottom > viewportTop,
        anchorHeight,
        anchorRelativeTop,
      };
    };
    const sample = (): void => {
      const frame = frameSample();
      probe.frames.push(frame);
      if (
        Math.abs(frame.width - 540) < 0.5 &&
        frame.anchorHeight !== null &&
        frame.anchorHeight === previousHeight &&
        frame.anchorRelativeTop !== null &&
        frame.anchorRelativeTop === previousRelativeTop
      ) {
        stableFrames += 1;
      } else {
        stableFrames = 0;
      }
      previousHeight = frame.anchorHeight;
      previousRelativeTop = frame.anchorRelativeTop;
      if (stableFrames >= 3 || probe.frames.length >= 60) {
        probe.finished = true;
        return;
      }
      requestAnimationFrame(sample);
    };
    requestAnimationFrame(sample);
    element.style.width = "540px";
  }, anchorChatId);
  await page.waitForFunction(
    () => window.__taskPanelResizeProbe?.finished === true,
  );
  return page.evaluate(() => window.__taskPanelResizeProbe?.frames ?? []);
}

async function bottomScrollGeometry(
  scrollport: Locator,
  anchorChatId: string,
): Promise<BottomScrollGeometry> {
  return scrollport.evaluate((element, chatId) => {
    const row = element.querySelector<HTMLElement>(
      `[data-testid="task-panel-archived-bot-row"][data-chat-id="${chatId}"]`,
    );
    if (row === null) throw new Error("the last archived bot row is missing");
    const port = element.getBoundingClientRect();
    const rowBox = row.getBoundingClientRect();
    const viewportTop = port.top + element.clientTop;
    const viewportBottom = viewportTop + element.clientHeight;
    return {
      scrollTop: element.scrollTop,
      maxScrollTop: element.scrollHeight - element.clientHeight,
      scrollHeight: element.scrollHeight,
      clientHeight: element.clientHeight,
      anchorHeight: rowBox.height,
      anchorRelativeTop: rowBox.top - port.top,
      anchorIntersects:
        rowBox.top < viewportBottom && rowBox.bottom > viewportTop,
    };
  }, anchorChatId);
}

function expectEveryFrameToRetainRows(
  frames: ReadonlyArray<ResizeFrameSample>,
): void {
  expect(frames.length).toBeGreaterThanOrEqual(3);
  expect(frames.length).toBeLessThan(60);
  expect(frames.every((frame) => frame.intersectingChatId !== null)).toBe(true);
  expect(
    frames.every(
      (frame) =>
        frame.hitChatIds.length === 3 &&
        frame.hitChatIds.every(
          (hitChatId) => hitChatId === frame.intersectingChatId,
        ),
    ),
  ).toBe(true);
}

test("wrapped archived bot heights remeasure after width and root-size changes without moving the visible anchor", async ({
  page,
}) => {
  const browserErrors: string[] = [];
  page.on("pageerror", (error) => browserErrors.push(error.message));
  page.on("console", (message) => {
    if (message.type() === "error") browserErrors.push(message.text());
  });
  const scrollport = await open(page);
  const wrapped = await scrollToBot(page, scrollport, 40);
  const wideHeight = await wrapped.evaluate(
    (element) => element.getBoundingClientRect().height,
  );
  await scrollToBot(page, scrollport, 70);
  const topRowBeforeWidth = await archivedRowAtTopEdge(scrollport);

  await scrollport.evaluate((element) => {
    element.style.width = "220px";
  });
  await nextFrames(page, 3);
  const topRowAfterWidth = await archivedRowAtTopEdge(scrollport);
  expect(topRowAfterWidth.chatId).toBe(topRowBeforeWidth.chatId);
  expect(topRowAfterWidth.relativeTop).toBeCloseTo(
    topRowBeforeWidth.relativeTop,
    0,
  );
  await expect(wrapped).toHaveCount(0);

  await scrollToBot(page, scrollport, 40);
  await nextFrames(page, 2);
  const narrowHeight = await wrapped.evaluate(
    (element) => element.getBoundingClientRect().height,
  );
  expect(narrowHeight).toBeGreaterThan(wideHeight);

  const narrowAnchor = await scrollToBot(page, scrollport, 70);
  const narrowAnchorOffset = await relativeTop(scrollport, narrowAnchor);
  const topRowBefore = await archivedRowAtTopEdge(scrollport);
  const bot070Before = narrowAnchorOffset;
  await page.evaluate(() => {
    document.documentElement.style.fontSize = "15px";
  });
  try {
    await nextFrames(page, 3);
    const topRowAfter = await archivedRowAtTopEdge(scrollport);
    const bot070After = await relativeTop(scrollport, narrowAnchor);
    await test.info().attach("root-size-anchor-diagnostics.json", {
      body: JSON.stringify(
        { topRowBefore, topRowAfter, bot070Before, bot070After },
        null,
        2,
      ),
      contentType: "application/json",
    });
    console.warn(
      "Root-size row anchors:",
      JSON.stringify({ topRowBefore, topRowAfter, bot070Before, bot070After }),
    );
    expect(topRowAfter.chatId).toBe(topRowBefore.chatId);
    expect(topRowAfter.relativeTop).toBeCloseTo(topRowBefore.relativeTop, 0);
    const resizeObserverErrors = browserErrors.filter((message) =>
      message.includes("ResizeObserver loop"),
    );
    expect(resizeObserverErrors).toEqual([]);
  } finally {
    await page.evaluate(() => {
      document.documentElement.style.removeProperty("font-size");
    });
  }
});

test("a wheel scroll supersedes a queued width reset", async ({ page }) => {
  const browserErrors: string[] = [];
  page.on("pageerror", (error) => browserErrors.push(error.message));
  page.on("console", (message) => {
    if (message.type() === "error") browserErrors.push(message.text());
  });
  const scrollport = await open(page);
  await scrollToBot(page, scrollport, 70);
  const scrollportBox = await scrollport.boundingBox();
  if (scrollportBox === null) throw new Error("the Bots scrollport has no box");
  await page.mouse.move(
    scrollportBox.x + scrollportBox.width / 2,
    scrollportBox.y + scrollportBox.height / 2,
  );
  const before = await scrollport.evaluate((element) => element.scrollTop);
  await scrollport.evaluate((element) => {
    element.style.width = "220px";
  });
  await page.mouse.wheel(0, 180);
  await wheelsDelivered(page, [{ deltaX: 0, deltaY: 180 }], 0);
  await nextFrames(page, 3);
  const after = await scrollport.evaluate((element) => element.scrollTop);
  expect(after).toBeGreaterThan(before + 100);
  expect(
    browserErrors.filter((message) => message.includes("ResizeObserver loop")),
  ).toEqual([]);
});

test("a wrapping archived row above the viewport keeps its following row in place when narrowed", async ({
  page,
}) => {
  const scrollport = await open(page);
  const wrapping = await scrollToBot(page, scrollport, 60);
  const following = await scrollToBot(page, scrollport, 61);
  await alignBotAtClientTop(page, scrollport, following);

  const wrappingBefore = await wrapping.boundingBox();
  const followingBefore = await following.boundingBox();
  if (wrappingBefore === null || followingBefore === null) {
    throw new Error("the adjacent archived bot rows have no boxes");
  }
  const topRowBefore = await archivedRowAtTopEdge(scrollport);
  expect(topRowBefore.chatId).toBe("task-panel-resize-archived-061");
  const scrollportBox = await scrollport.boundingBox();
  if (scrollportBox === null) throw new Error("the scrollport has no box");
  const clientTop = await scrollport.evaluate((element) => element.clientTop);
  expect(wrappingBefore.y + wrappingBefore.height).toBeLessThanOrEqual(
    scrollportBox.y + clientTop,
  );
  const anchorOffset = await relativeTop(scrollport, following);

  await scrollport.evaluate((element) => {
    element.style.width = "220px";
  });
  await nextFrames(page, 3);

  const wrappingAfter = await wrapping.boundingBox();
  const followingAfter = await following.boundingBox();
  if (wrappingAfter === null || followingAfter === null) {
    throw new Error(
      "the adjacent archived bot rows have no boxes after resize",
    );
  }
  const topRowAfter = await archivedRowAtTopEdge(scrollport);
  expect(wrappingAfter.height).toBeGreaterThan(wrappingBefore.height);
  expect(topRowAfter.chatId).toBe("task-panel-resize-archived-061");
  expect(topRowAfter.relativeTop).toBeCloseTo(anchorOffset, 0);
  expect(followingAfter.y).toBeCloseTo(followingBefore.y, 0);
});

test("two rapid width changes keep the final wrapped-row geometry", async ({
  page,
}) => {
  const browserErrors: string[] = [];
  page.on("pageerror", (error) => browserErrors.push(error.message));
  page.on("console", (message) => {
    if (message.type() === "error") browserErrors.push(message.text());
  });
  const scrollport = await open(page);
  const wrapping = await scrollToBot(page, scrollport, 60);
  const following = await scrollToBot(page, scrollport, 61);
  await alignBotAtClientTop(page, scrollport, following);

  const wrappingBefore = await wrapping.boundingBox();
  const followingBefore = await following.boundingBox();
  if (wrappingBefore === null || followingBefore === null) {
    throw new Error("the adjacent archived bot rows have no boxes");
  }
  const topRowBefore = await archivedRowAtTopEdge(scrollport);
  expect(topRowBefore.chatId).toBe("task-panel-resize-archived-061");
  const anchorOffset = await relativeTop(scrollport, following);
  await scrollport.evaluate((element) => {
    const probe: { ready: boolean; widths: number[] } = {
      ready: false,
      widths: [],
    };
    window.__taskPanelResizeProbe = probe;
    const observer = new ResizeObserver((entries) => {
      const width = entries.find((entry) => entry.target === element)
        ?.contentRect.width;
      if (width === undefined) return;
      if (!probe.ready) {
        probe.ready = true;
        return;
      }
      probe.widths.push(width);
      if (probe.widths.length === 1) {
        requestAnimationFrame(() => {
          element.style.width = "220px";
        });
      } else if (probe.widths.length === 2) {
        observer.disconnect();
      }
    });
    observer.observe(element);
  });
  await page.waitForFunction(
    () => window.__taskPanelResizeProbe?.ready === true,
  );
  await scrollport.evaluate((element) => {
    element.style.width = "260px";
  });
  await expect
    .poll(() =>
      page.evaluate(() => window.__taskPanelResizeProbe?.widths.length ?? 0),
    )
    .toBe(2);
  const observedWidths = await page.evaluate(
    () => window.__taskPanelResizeProbe?.widths ?? [],
  );
  expect(observedWidths).toHaveLength(2);
  expect(observedWidths[1]).toBeLessThan(observedWidths[0]);
  await nextFrames(page, 3);

  const wrappingAfter = await wrapping.boundingBox();
  const followingAfter = await following.boundingBox();
  if (wrappingAfter === null || followingAfter === null) {
    throw new Error(
      "the adjacent archived bot rows have no boxes after resize",
    );
  }
  expect(wrappingAfter.height).toBeGreaterThan(wrappingBefore.height);
  expect(followingAfter.y).toBeCloseTo(followingBefore.y, 0);
  expect(await relativeTop(scrollport, following)).toBeCloseTo(anchorOffset, 0);
  expect(
    await scrollport.evaluate(
      (element) => element.getBoundingClientRect().width,
    ),
  ).toBe(220);
  expect(
    browserErrors.filter((message) => message.includes("ResizeObserver loop")),
  ).toEqual([]);
});

test("widening a wrapped archived row keeps the 460px viewport painted and hit-testable on every frame", async ({
  page,
}) => {
  await page.setViewportSize({ width: 700, height: 560 });
  const scrollport = await open(page);
  await scrollport.evaluate((element) => {
    element.style.width = "220px";
  });
  await nextFrames(page, 3);
  const anchor = await scrollToBot(page, scrollport, 40);
  await alignBotAtClientTop(page, scrollport, anchor);
  const narrowHeight = await anchor.evaluate(
    (element) => element.getBoundingClientRect().height,
  );
  expect(narrowHeight).toBeGreaterThan(48);

  const relativeTopBefore = await relativeTop(scrollport, anchor);
  const frames = await widenAndObserveFrames(
    page,
    scrollport,
    "task-panel-resize-archived-040",
  );
  expectEveryFrameToRetainRows(frames);
  expect(frames.every((frame) => frame.anchorIntersects)).toBe(true);
  expect(frames.at(-1)?.anchorRelativeTop).not.toBeNull();
  expect(frames.at(-1)?.anchorRelativeTop).toBeCloseTo(relativeTopBefore, 0);

  const wideHeight = await anchor.evaluate(
    (element) => element.getBoundingClientRect().height,
  );
  expect(wideHeight).toBeLessThan(narrowHeight);
  const hitChatIds = await scrollport.evaluate((element, chatId) => {
    const row = element.querySelector<HTMLElement>(
      `[data-testid="task-panel-archived-bot-row"][data-chat-id="${chatId}"]`,
    );
    if (row === null) return [];
    const port = element.getBoundingClientRect();
    const rowBox = row.getBoundingClientRect();
    const y = rowBox.top + rowBox.height / 2;
    return [0.2, 0.5, 0.8].map((portion) => {
      const x = port.left + element.clientLeft + element.clientWidth * portion;
      return (
        document
          .elementFromPoint(x, y)
          ?.closest<HTMLElement>('[data-testid="task-panel-archived-bot-row"]')
          ?.dataset.chatId ?? null
      );
    });
  }, "task-panel-resize-archived-040");
  expect(hitChatIds).toEqual([
    "task-panel-resize-archived-040",
    "task-panel-resize-archived-040",
    "task-panel-resize-archived-040",
  ]);
});

test("widening at the near-bottom viewport edge keeps the final archived row visible", async ({
  page,
}) => {
  await page.setViewportSize({ width: 700, height: 560 });
  const scrollport = await open(page);
  await scrollport.evaluate((element) => {
    element.style.width = "220px";
  });
  await nextFrames(page, 3);
  const anchor = await scrollToBot(page, scrollport, 89);
  await scrollport.evaluate((element) => {
    element.scrollTop = element.scrollHeight;
  });
  await nextFrames(page, 2);
  await expect(anchor).toBeVisible();
  const beforeWiden = await bottomScrollGeometry(
    scrollport,
    "task-panel-resize-archived-089",
  );
  expect(beforeWiden.scrollTop).toBeCloseTo(beforeWiden.maxScrollTop, 0);
  expect(beforeWiden.anchorIntersects).toBe(true);

  const frames = await widenAndObserveFrames(
    page,
    scrollport,
    "task-panel-resize-archived-089",
  );
  expectEveryFrameToRetainRows(frames);
  expect(frames.every((frame) => frame.anchorIntersects)).toBe(true);
  const afterWiden = await bottomScrollGeometry(
    scrollport,
    "task-panel-resize-archived-089",
  );
  await test.info().attach("near-bottom-widen-geometry.json", {
    body: JSON.stringify({ beforeWiden, afterWiden, frames }, null, 2),
    contentType: "application/json",
  });
  expect(afterWiden.scrollTop).toBeCloseTo(afterWiden.maxScrollTop, 0);
  expect(afterWiden.anchorIntersects).toBe(true);
  expect(afterWiden.anchorHeight).toBeLessThan(beforeWiden.anchorHeight);
  expect(afterWiden.anchorRelativeTop).toBeGreaterThan(
    beforeWiden.anchorRelativeTop,
  );
  await expect(anchor).toBeVisible();
  const hitChatIds = await scrollport.evaluate((element, chatId) => {
    const row = element.querySelector<HTMLElement>(
      `[data-testid="task-panel-archived-bot-row"][data-chat-id="${chatId}"]`,
    );
    if (row === null) return [];
    const port = element.getBoundingClientRect();
    const rowBox = row.getBoundingClientRect();
    const y = Math.min(
      rowBox.bottom - 1,
      Math.max(rowBox.top + 1, port.top + element.clientTop + 20),
    );
    return [0.2, 0.5, 0.8].map((portion) => {
      const x = port.left + element.clientLeft + element.clientWidth * portion;
      return (
        document
          .elementFromPoint(x, y)
          ?.closest<HTMLElement>('[data-testid="task-panel-archived-bot-row"]')
          ?.dataset.chatId ?? null
      );
    });
  }, "task-panel-resize-archived-089");
  expect(hitChatIds).toEqual([
    "task-panel-resize-archived-089",
    "task-panel-resize-archived-089",
    "task-panel-resize-archived-089",
  ]);
});
