import { expect, test, type Locator, type Page } from "@playwright/test";
import {
  chromeLaunchOptions,
  fixture,
  nextFrames,
  wheelsDelivered,
} from "./support/fixtures.ts";

declare global {
  interface Window {
    __taskPanelResizeProbe?: {
      readonly ready: boolean;
      readonly widths: number[];
      frames?: ResizeFrameSample[];
      observerFrames?: ResizeFrameSample[];
      observerAfterRafCount?: number;
      start?: () => void;
      startOnScroll?: () => void;
      scrollTopAtWidthChange?: number;
      finished?: boolean;
    };
  }
}

interface ResizeFrameSample {
  readonly phase: "resize-observer" | "animation-frame";
  readonly width: number;
  readonly contentWidth: number;
  readonly scrollHeight: number;
  readonly maxScrollTop: number;
  readonly scrollbarWidth: number;
  readonly scrollTop: number;
  readonly intersectingChatId: string | null;
  readonly hitChatIds: ReadonlyArray<string | null>;
  readonly viewportHitChatIds: ReadonlyArray<ReadonlyArray<string | null>>;
  readonly anchorIntersects: boolean;
  readonly anchorHeight: number | null;
  readonly anchorRelativeTop: number | null;
}

interface ResizeProbeResult {
  readonly frames: ReadonlyArray<ResizeFrameSample>;
  readonly observerFrames: ReadonlyArray<ResizeFrameSample>;
  readonly observerAfterRafCount: number;
  readonly scrollTopAtWidthChange: number | null;
}

interface ResizeProbeOptions {
  readonly anchorChatId: string;
  readonly scrollDelta: number;
  readonly forceClassicScrollbar: boolean;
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
test.use({
  launchOptions: {
    ...chromeLaunchOptions(["--enable-features=OverlayScrollbar:mode/classic"]),
    ignoreDefaultArgs: ["--hide-scrollbars"],
  },
});

async function open(page: Page): Promise<Locator> {
  await page.goto(fixture("task-panel-bots-resize"));
  const scrollport = page.getByTestId("task-panel-bots-scrollport");
  await expect(
    page.getByTestId("task-panel-archived-bot-row").first(),
  ).toBeVisible();
  await nextFrames(page, 2);
  return scrollport;
}

test("Bots search stays visible and hit-testable while archived rows scroll", async ({
  page,
}) => {
  const scrollport = await open(page);
  const search = page.getByTestId("task-panel-bots-search-input");
  await expect(search).toBeVisible();
  const port = await scrollport.boundingBox();
  if (port === null) throw new Error("Bots scrollport has no box");
  await page.mouse.move(port.x + port.width / 2, port.y + port.height * 0.7);
  await page.mouse.wheel(0, 950);
  await expect
    .poll(() => scrollport.evaluate((element) => element.scrollTop))
    .toBeGreaterThan(600);
  const position = await search.evaluate((element) => {
    const box = element.getBoundingClientRect();
    const hit = document.elementFromPoint(
      box.x + box.width / 2,
      box.y + box.height / 2,
    );
    return {
      top: box.top,
      bottom: box.bottom,
      hit: hit === element || element.contains(hit),
    };
  });
  expect(position.top).toBeGreaterThanOrEqual(port.y);
  expect(position.bottom).toBeLessThanOrEqual(port.y + port.height);
  expect(position.hit).toBe(true);
  await search.click();
  await expect(search).toBeFocused();
});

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
  options: ResizeProbeOptions,
): Promise<ResizeProbeResult> {
  await scrollport.evaluate((element, input) => {
    if (!(element instanceof HTMLElement)) {
      throw new Error("the Bots scrollport is not an HTML element");
    }
    const probe: {
      ready: boolean;
      readonly widths: number[];
      frames: ResizeFrameSample[];
      observerFrames: ResizeFrameSample[];
      observerAfterRafCount: number;
      start?: () => void;
      startOnScroll?: () => void;
      scrollTopAtWidthChange?: number;
      finished: boolean;
    } = {
      ready: false,
      widths: [],
      frames: [],
      observerFrames: [],
      observerAfterRafCount: 0,
      finished: false,
    };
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
        // A one-pixel sliver's midpoint can round onto the next row in hit testing.
        return (
          Math.min(rect.bottom, viewportBottom) -
            Math.max(rect.top, viewportTop) >=
          2
        );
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
    const frameSample = (
      phase: ResizeFrameSample["phase"],
    ): ResizeFrameSample => {
      const port = element.getBoundingClientRect();
      const clientTop = port.top + element.clientTop;
      const viewportBottom = clientTop + element.clientHeight;
      const search = element.querySelector<HTMLElement>(
        '[data-testid="task-panel-bots-search-input"]',
      );
      const stickySearch = search?.closest<HTMLElement>(".sticky");
      const viewportTop = Math.max(
        clientTop,
        stickySearch?.getBoundingClientRect().bottom ?? clientTop,
      );
      const rows = Array.from(
        element.querySelectorAll<HTMLElement>(
          '[data-testid="task-panel-archived-bot-row"]',
        ),
      );
      const intersecting = visibleRow(rows, viewportTop, viewportBottom);
      const anchor = rows.find(
        (row) => row.dataset.chatId === input.anchorChatId,
      );
      const anchorRect = anchor?.getBoundingClientRect() ?? null;
      const anchorHeight = anchorRect?.height ?? null;
      const anchorRelativeTop =
        anchorRect === null ? null : anchorRect.top - port.top;
      const viewportHitChatIds = [
        0.08, 0.2, 0.32, 0.44, 0.56, 0.68, 0.8, 0.92,
      ].map((verticalPortion) => {
        const y =
          viewportTop + (viewportBottom - viewportTop) * verticalPortion;
        return [0.2, 0.5, 0.8].map((horizontalPortion) => {
          const x =
            port.left +
            element.clientLeft +
            element.clientWidth * horizontalPortion;
          return (
            document
              .elementFromPoint(x, y)
              ?.closest<HTMLElement>(
                '[data-testid="task-panel-archived-bot-row"]',
              )?.dataset.chatId ?? null
          );
        });
      });
      return {
        phase,
        width: port.width,
        contentWidth: element.clientWidth,
        scrollHeight: element.scrollHeight,
        maxScrollTop: element.scrollHeight - element.clientHeight,
        scrollbarWidth:
          element.offsetWidth - element.clientWidth - element.clientLeft,
        scrollTop: element.scrollTop,
        intersectingChatId: intersecting?.dataset.chatId ?? null,
        hitChatIds: hitTargets(intersecting, port, viewportTop, viewportBottom),
        viewportHitChatIds,
        anchorIntersects:
          anchorRect !== null &&
          anchorRect.top < viewportBottom &&
          anchorRect.bottom > viewportTop,
        anchorHeight,
        anchorRelativeTop,
      };
    };
    const sample = (): void => {
      const frame = frameSample("animation-frame");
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
      if (
        probe.observerFrames.length > 0 &&
        (stableFrames >= 3 || probe.frames.length >= 60)
      ) {
        probe.finished = true;
        return;
      }
      requestAnimationFrame(sample);
    };
    let observedWidth: number | null = null;
    const observer = new ResizeObserver((entries) => {
      const entry = entries.find((candidate) => candidate.target === element);
      if (entry === undefined) return;
      const width = entry.target.getBoundingClientRect().width;
      if (observedWidth === null) {
        observedWidth = width;
        probe.ready = true;
        return;
      }
      if (Math.abs(width - observedWidth) < 0.5) return;
      probe.widths.push(width);
      probe.observerFrames.push(frameSample("resize-observer"));
      probe.observerAfterRafCount = probe.frames.length;
      observer.disconnect();
    });
    observer.observe(element, { box: "border-box" });
    probe.start = () => {
      requestAnimationFrame(sample);
      if (input.forceClassicScrollbar) element.style.overflowY = "scroll";
      element.style.width = "540px";
    };
    probe.startOnScroll = () => {
      let trustedWheelSeen = false;
      const onWheel: EventListener = (event) => {
        if (!(event instanceof WheelEvent)) return;
        trustedWheelSeen = event.isTrusted;
      };
      const onScroll = (): void => {
        if (!trustedWheelSeen) return;
        element.removeEventListener("wheel", onWheel);
        element.removeEventListener("scroll", onScroll);
        probe.scrollTopAtWidthChange = element.scrollTop;
        probe.start?.();
      };
      element.addEventListener("wheel", onWheel, { passive: true });
      element.addEventListener("scroll", onScroll);
    };
  }, options);
  await page.waitForFunction(
    () => window.__taskPanelResizeProbe?.ready === true,
  );
  if (options.scrollDelta > 0) {
    const box = await scrollport.boundingBox();
    if (box === null) throw new Error("the scrollport has no box");
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await scrollport.evaluate(() => {
      window.__taskPanelResizeProbe?.startOnScroll?.();
    });
    await page.mouse.wheel(0, options.scrollDelta);
    await wheelsDelivered(
      page,
      [{ deltaX: 0, deltaY: options.scrollDelta }],
      0,
    );
    await page.waitForFunction(
      () => window.__taskPanelResizeProbe?.scrollTopAtWidthChange !== undefined,
    );
  } else {
    await scrollport.evaluate(() => {
      window.__taskPanelResizeProbe?.start?.();
    });
  }
  await page.waitForFunction(
    () => window.__taskPanelResizeProbe?.finished === true,
  );
  return page.evaluate(() => ({
    frames: window.__taskPanelResizeProbe?.frames ?? [],
    observerFrames: window.__taskPanelResizeProbe?.observerFrames ?? [],
    observerAfterRafCount:
      window.__taskPanelResizeProbe?.observerAfterRafCount ?? 0,
    scrollTopAtWidthChange:
      window.__taskPanelResizeProbe?.scrollTopAtWidthChange ?? null,
  }));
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

function expectEveryFrameToRetainRows(result: ResizeProbeResult): void {
  const frames = [
    ...result.observerFrames,
    ...result.frames.slice(result.observerAfterRafCount),
  ];
  expect(frames.length).toBeGreaterThanOrEqual(3);
  expect(result.frames.length).toBeLessThan(60);
  expect(result.observerFrames).toHaveLength(1);
  expect(result.observerFrames[0]?.phase).toBe("resize-observer");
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
  expect(
    frames.every(
      (frame) =>
        frame.viewportHitChatIds.length === 8 &&
        frame.viewportHitChatIds.every(
          (hits) =>
            hits.length === 3 &&
            hits[0] !== null &&
            hits[1] === hits[0] &&
            hits[2] === hits[0],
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

test("narrowing at the bottom keeps the original top row and offset", async ({
  page,
}) => {
  const scrollport = await open(page);
  await scrollToBot(page, scrollport, 89);
  await scrollport.evaluate((element) => {
    element.scrollTop = element.scrollHeight;
  });
  await expect
    .poll(() =>
      scrollport.evaluate(
        (element) =>
          element.scrollHeight - element.clientHeight - element.scrollTop,
      ),
    )
    .toBeLessThanOrEqual(0.5);

  const before = await archivedRowAtTopEdge(scrollport);
  const beforeScrollTop = await scrollport.evaluate(
    (element) => element.scrollTop,
  );
  const beforeMaxScrollTop = await scrollport.evaluate(
    (element) => element.scrollHeight - element.clientHeight,
  );
  expect(beforeScrollTop).toBeCloseTo(beforeMaxScrollTop, 0);

  await scrollport.evaluate((element) => {
    element.style.width = "220px";
  });
  await nextFrames(page, 3);

  const after = await archivedRowAtTopEdge(scrollport);
  expect(after.chatId).toBe(before.chatId);
  expect(after.relativeTop).toBeCloseTo(before.relativeTop, 0);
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
  const frames = await widenAndObserveFrames(page, scrollport, {
    anchorChatId: "task-panel-resize-archived-040",
    scrollDelta: 0,
    forceClassicScrollbar: false,
  });
  expectEveryFrameToRetainRows(frames);
  const paintedFrames = [
    ...frames.observerFrames,
    ...frames.frames.slice(frames.observerAfterRafCount),
  ];
  expect(paintedFrames.every((frame) => frame.anchorIntersects)).toBe(true);
  expect(frames.frames.at(-1)?.anchorRelativeTop).not.toBeNull();
  expect(frames.frames.at(-1)?.anchorRelativeTop).toBeCloseTo(
    relativeTopBefore,
    0,
  );

  const wideHeight = await anchor.evaluate(
    (element) => element.getBoundingClientRect().height,
  );
  expect(wideHeight).toBeLessThan(narrowHeight);
});

test("active scrolling during widening keeps every viewport column painted", async ({
  page,
}) => {
  const browserErrors: string[] = [];
  page.on("pageerror", (error) => browserErrors.push(error.message));
  page.on("console", (message) => {
    if (message.type() === "error") browserErrors.push(message.text());
  });
  await page.setViewportSize({ width: 700, height: 560 });
  const scrollport = await open(page);
  await scrollport.evaluate((element) => {
    element.style.width = "220px";
  });
  await nextFrames(page, 3);
  await scrollToBot(page, scrollport, 40);
  const beforeScrollTop = await scrollport.evaluate(
    (element) => element.scrollTop,
  );

  const probe = await widenAndObserveFrames(page, scrollport, {
    anchorChatId: "task-panel-resize-archived-040",
    scrollDelta: 140,
    forceClassicScrollbar: false,
  });
  expectEveryFrameToRetainRows(probe);
  expect(probe.scrollTopAtWidthChange).not.toBeNull();
  expect(probe.scrollTopAtWidthChange).toBeGreaterThan(beforeScrollTop + 80);
  expect(probe.frames.at(-1)?.scrollTop).toBeGreaterThan(beforeScrollTop + 80);
  expect(
    browserErrors.filter((message) => message.includes("ResizeObserver loop")),
  ).toEqual([]);
});

test("a forced classic scrollbar transition remeasures the widened viewport", async ({
  page,
}) => {
  const browserErrors: string[] = [];
  page.on("pageerror", (error) => browserErrors.push(error.message));
  page.on("console", (message) => {
    if (message.type() === "error") browserErrors.push(message.text());
  });
  await page.setViewportSize({ width: 700, height: 560 });
  const scrollport = await open(page);
  await scrollport.evaluate((element) => {
    const style = document.createElement("style");
    style.textContent =
      '[data-testid="task-panel-bots-scrollport"]::-webkit-scrollbar { width: 16px !important; }';
    document.head.append(style);
    element.setAttribute("data-native-scrollbar", "");
    element.style.width = "220px";
    element.style.overflowY = "hidden";
  });
  await nextFrames(page, 3);
  await scrollToBot(page, scrollport, 40);
  const scrollbarWidthBefore = await scrollport.evaluate((element) => {
    if (!(element instanceof HTMLElement)) {
      throw new Error("the Bots scrollport is not an HTML element");
    }
    return element.offsetWidth - element.clientWidth - element.clientLeft;
  });
  expect(scrollbarWidthBefore).toBe(0);

  const probe = await widenAndObserveFrames(page, scrollport, {
    anchorChatId: "task-panel-resize-archived-040",
    scrollDelta: 0,
    forceClassicScrollbar: true,
  });
  const firstResizeObserverSample = probe.observerFrames.at(0);
  if (firstResizeObserverSample === undefined) {
    throw new Error("the widened viewport ResizeObserver sample is missing");
  }
  if (firstResizeObserverSample.scrollbarWidth <= 0) {
    test.skip(true, "the browser uses overlay scrollbars");
  }
  expectEveryFrameToRetainRows(probe);
  expect(firstResizeObserverSample.width).toBe(540);
  expect(firstResizeObserverSample.contentWidth).toBeLessThan(
    firstResizeObserverSample.width,
  );
  expect(firstResizeObserverSample.scrollbarWidth).toBeGreaterThan(0);
  expect(
    browserErrors.filter((message) => message.includes("ResizeObserver loop")),
  ).toEqual([]);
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
  await expect
    .poll(() =>
      scrollport.evaluate(
        (element) =>
          element.scrollHeight - element.clientHeight - element.scrollTop,
      ),
    )
    .toBeLessThanOrEqual(0.5);
  await expect(anchor).toBeVisible();
  const beforeWiden = await bottomScrollGeometry(
    scrollport,
    "task-panel-resize-archived-089",
  );
  expect(beforeWiden.scrollTop).toBeCloseTo(beforeWiden.maxScrollTop, 0);
  expect(beforeWiden.anchorIntersects).toBe(true);

  const frames = await widenAndObserveFrames(page, scrollport, {
    anchorChatId: "task-panel-resize-archived-089",
    scrollDelta: 0,
    forceClassicScrollbar: false,
  });
  expectEveryFrameToRetainRows(frames);
  expect(
    [
      ...frames.observerFrames,
      ...frames.frames.slice(frames.observerAfterRafCount),
    ].every((frame) => frame.anchorIntersects),
  ).toBe(true);
  const afterWiden = await bottomScrollGeometry(
    scrollport,
    "task-panel-resize-archived-089",
  );
  const firstCommittedFrame = frames.observerFrames.at(0);
  if (firstCommittedFrame === undefined) {
    throw new Error("the first post-reset ResizeObserver sample is missing");
  }
  const laterMaximums = frames.frames
    .slice(frames.observerAfterRafCount)
    .map((frame) => frame.maxScrollTop);
  expect(laterMaximums).toEqual(
    laterMaximums.map(() => firstCommittedFrame.maxScrollTop),
  );
  await test.info().attach("near-bottom-widen-geometry.json", {
    body: JSON.stringify({ beforeWiden, afterWiden, frames }, null, 2),
    contentType: "application/json",
  });
  expect(
    afterWiden.scrollTop,
    JSON.stringify({ beforeWiden, afterWiden, frames }, null, 2),
  ).toBeCloseTo(afterWiden.maxScrollTop, 0);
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
