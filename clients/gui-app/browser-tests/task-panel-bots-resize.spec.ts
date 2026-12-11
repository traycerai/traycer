import { expect, test, type Locator, type Page } from "@playwright/test";
import { fixture, nextFrames, wheelsDelivered } from "./support/fixtures.ts";

declare global {
  interface Window {
    __taskPanelResizeProbe?: {
      readonly ready: boolean;
      readonly widths: number[];
    };
  }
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
