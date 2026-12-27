import { expect, test, type Locator, type Page } from "@playwright/test";
import {
  chromeLaunchOptions,
  fixture,
  nextFrames,
  wheelsDelivered,
} from "./support/fixtures.ts";

declare global {
  interface Window {
    __botsResizeSuspense?: { suspend: () => void; resume: () => void };
    __botsResizeFailure?: {
      setFailed: (failed: boolean) => void;
      renderedFailed: boolean | null;
    };
    __botsResizeReveal?: (chatId: string) => void;
    __botsResizeReturn?: Promise<LiveReturnFrame[]>;
    __botsResizeSample?: (trustedWheel: boolean) => LiveReturnFrame;
    __botsCompensationWrites?: Array<{ before: number; target: number | null }>;
    __botsCompensationRestore?: () => void;
    __botsResizeResetDelivered?: boolean;
    __taskPanelResizeProbe?: {
      readonly ready: boolean;
      readonly widths: number[];
      frames?: ResizeFrameSample[];
      observerFrames?: ResizeFrameSample[];
      observerAfterRafCount?: number;
      start?: () => void;
      startOnScroll?: () => void;
      scrollTopAtWidthChange?: number;
      wheelAnchor?: TopEdgeRow | null;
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
  readonly viewportHitsVisible: boolean;
  readonly anchorIntersects: boolean;
  readonly anchorHeight: number | null;
  readonly anchorRelativeTop: number | null;
}

interface ResizeProbeResult {
  readonly frames: ReadonlyArray<ResizeFrameSample>;
  readonly observerFrames: ReadonlyArray<ResizeFrameSample>;
  readonly observerAfterRafCount: number;
  readonly scrollTopAtWidthChange: number | null;
  readonly wheelAnchor: TopEdgeRow | null;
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

interface LiveReturnFrame {
  readonly scrollTop: number;
  readonly targetHeight: number;
  readonly successorHeight: number;
  readonly gap: number;
  readonly powers: string | null;
  readonly activity: string | null;
  readonly fit: string | null;
  readonly ping: boolean;
  readonly pingVisible: boolean;
  readonly pingContained: boolean;
  readonly hits: ReadonlyArray<string | null>;
  readonly trustedWheel: boolean;
}

test("a returning live bot and its successor keep their gutter after a failure changes offscreen", async ({
  page,
}) => {
  await page.goto(`${fixture("task-panel-bots-resize")}?live=1`);
  const port = page.getByTestId("task-panel-bots-scrollport");
  const targetId = "task-panel-resize-live-040";
  const successorId = "task-panel-resize-live-041";
  const target = port.locator(
    `[data-testid="task-panel-bot-row"][data-chat-id="${targetId}"]`,
  );
  const successor = port.locator(
    `[data-testid="task-panel-bot-row"][data-chat-id="${successorId}"]`,
  );
  await page.evaluate(() => {
    document.documentElement.style.fontSize = "16px";
    const scroller = document.querySelector<HTMLElement>(
      '[data-testid="task-panel-bots-scrollport"]',
    );
    if (scroller === null) throw new Error("no Bots scroller");
    scroller.style.width = "380px";
  });
  await expect
    .poll(() => page.evaluate(() => window.__botsResizeFailure?.renderedFailed))
    .toBe(false);
  await expect(port.locator("[data-panel-font-probe]")).toHaveCount(1);
  await expect(port.getByRole("tree")).toHaveCount(0);
  for (let top = 0; top <= 6_000; top += 360) {
    await port.evaluate((element, nextTop) => {
      element.scrollTop = nextTop;
    }, top);
    await nextFrames(page, 1);
    if ((await target.count()) === 1 && (await successor.count()) === 1) break;
  }
  await expect(target).toHaveCount(1);
  await expect(successor).toHaveCount(1);
  await port.evaluate((element, id) => {
    const row = element.querySelector<HTMLElement>(
      `[data-testid="task-panel-bot-row"][data-chat-id="${id}"]`,
    );
    const search = element.querySelector<HTMLElement>(
      '[data-testid="task-panel-bots-search-bar"]',
    );
    if (row === null || search === null)
      throw new Error("no warm row or Search");
    element.scrollTop +=
      row.getBoundingClientRect().top -
      search.getBoundingClientRect().bottom -
      40;
  }, targetId);
  await nextFrames(page, 2);

  await port.evaluate(
    (element, ids) => {
      const inside = (inner: DOMRect, outer: DOMRect): boolean =>
        inner.top >= outer.top &&
        inner.bottom <= outer.bottom &&
        inner.left >= outer.left &&
        inner.right <= outer.right;
      const pingState = (row: HTMLElement, rowBox: DOMRect) => {
        const marks = row.querySelector<HTMLElement>(
          '[data-testid="bot-state-marks"]',
        );
        if (marks === null) throw new Error("no status line");
        const ping = marks.querySelector<HTMLElement>(
          '[data-testid="bot-failed-ping"]:not([inert] *)',
        );
        if (ping === null)
          return {
            fit: marks.dataset.marksFit ?? null,
            ping: false,
            pingVisible: false,
            pingContained: false,
          };
        const pingBox = ping.getBoundingClientRect();
        return {
          fit: marks.dataset.marksFit ?? null,
          ping: true,
          pingVisible: ping.checkVisibility({
            checkOpacity: true,
            checkVisibilityCSS: true,
          }),
          pingContained:
            inside(pingBox, marks.getBoundingClientRect()) &&
            inside(pingBox, rowBox),
        };
      };
      const hitRow = (
        row: HTMLElement,
        top: number,
        bottom: number,
        portBox: DOMRect,
      ): string | null => {
        const box = row.getBoundingClientRect();
        const y1 = Math.max(top, box.top),
          y2 = Math.min(bottom, box.bottom);
        if (y2 <= y1) return null;
        const x = Math.max(portBox.left + element.clientLeft, box.left) + 20;
        const hit = document.elementFromPoint(x, (y1 + y2) / 2);
        if (
          hit === null ||
          !hit.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })
        )
          return null;
        return (
          hit.closest<HTMLElement>('[data-testid="task-panel-bot-row"]')
            ?.dataset.chatId ?? null
        );
      };
      window.__botsResizeSample = (trustedWheel): LiveReturnFrame => {
        const rows = ids.map((id) =>
          element.querySelector<HTMLElement>(
            `[data-testid="task-panel-bot-row"][data-chat-id="${id}"]`,
          ),
        );
        const [first, second] = rows;
        if (first === null || second === null)
          throw new Error(
            "returning rows are not mounted in the sampled frame",
          );
        const a = first.getBoundingClientRect(),
          b = second.getBoundingClientRect();
        const portBox = element.getBoundingClientRect();
        const search = element.querySelector<HTMLElement>(
          '[data-testid="task-panel-bots-search-bar"]',
        );
        if (search === null) throw new Error("Search is missing");
        const top = Math.max(
          portBox.top + element.clientTop,
          search.getBoundingClientRect().bottom,
        );
        const bottom = portBox.top + element.clientTop + element.clientHeight;
        return {
          scrollTop: element.scrollTop,
          targetHeight: a.height,
          successorHeight: b.height,
          gap: b.top - a.bottom,
          powers: first.dataset.chatPowers ?? null,
          activity:
            first.querySelector('[data-testid="bot-activity-word"]')
              ?.textContent ?? null,
          ...pingState(first, a),
          hits: [
            hitRow(first, top, bottom, portBox),
            hitRow(second, top, bottom, portBox),
          ],
          trustedWheel,
        };
      };
    },
    [targetId, successorId],
  );
  const sample = (): Promise<LiveReturnFrame> =>
    page.evaluate(() => {
      if (window.__botsResizeSample === undefined)
        throw new Error("sample not installed");
      return window.__botsResizeSample(false);
    });

  const warm = await sample();
  expect(warm.powers).toBe("full");
  expect(warm.activity).toBe("Idle");
  expect(warm.fit).toBe("full");
  expect(warm.ping).toBe(false);
  expect(warm.gap).toBeCloseTo(1, 0);
  expect(warm.hits).toEqual([targetId, successorId]);
  const returnTop = warm.scrollTop;

  const scrollAway = async (): Promise<void> => {
    await port.evaluate((element) => {
      element.scrollTop = 0;
    });
    await expect(target).toHaveCount(0);
    await expect(successor).toHaveCount(0);
  };
  const returnByWheel = async (): Promise<LiveReturnFrame[]> => {
    await port.evaluate((element) => {
      let trustedWheel = false;
      element.addEventListener(
        "wheel",
        (event) => {
          trustedWheel = event.isTrusted;
        },
        { once: true },
      );
      window.__botsResizeReturn = new Promise((resolve, reject) => {
        element.addEventListener(
          "scroll",
          () => {
            const frames: LiveReturnFrame[] = [];
            const read = (): LiveReturnFrame => {
              if (window.__botsResizeSample === undefined)
                throw new Error("sample not installed");
              return window.__botsResizeSample(trustedWheel);
            };
            const frame = (): void => {
              try {
                frames.push(read());
                if (frames.length === 3) resolve(frames);
                else requestAnimationFrame(frame);
              } catch (error) {
                reject(
                  error instanceof Error ? error : new Error(String(error)),
                );
              }
            };
            requestAnimationFrame(frame);
          },
          { once: true },
        );
      });
    });
    const box = await port.boundingBox();
    if (box === null) throw new Error("no scrollport box");
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.wheel(0, returnTop);
    return page.evaluate(async () => {
      if (window.__botsResizeReturn === undefined)
        throw new Error("return capture not armed");
      return window.__botsResizeReturn;
    });
  };

  for (const failed of [true, false]) {
    await scrollAway();
    await page.evaluate(
      (next) => window.__botsResizeFailure?.setFailed(next),
      failed,
    );
    await expect
      .poll(() =>
        page.evaluate(() => window.__botsResizeFailure?.renderedFailed),
      )
      .toBe(failed);
    expect(await target.count()).toBe(0);
    expect(await successor.count()).toBe(0);
    const frames = await returnByWheel();
    expect(frames).toHaveLength(3);
    for (const frame of frames) {
      expect(frame.trustedWheel).toBe(true);
      expect(frame.powers).toBe("full");
      expect(frame.activity).toBe(failed ? null : "Idle");
      expect(frame.fit).toBe("full");
      expect(frame.ping).toBe(failed);
      expect(frame.pingVisible).toBe(failed);
      expect(frame.pingContained).toBe(failed);
      expect(frame.targetHeight).toBeCloseTo(warm.targetHeight, 0);
      expect(frame.successorHeight).toBeCloseTo(warm.successorHeight, 0);
      expect(frame.gap).toBeCloseTo(warm.gap, 0);
      expect(frame.hits).toEqual([targetId, successorId]);
    }
  }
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

test("search collapses the real scroll range and clearing returns the archived list at its clamped position", async ({
  page,
}) => {
  const scrollport = await open(page);
  const archivedForty = await scrollToBot(page, scrollport, 40);
  const before = await scrollport.evaluate((element) => ({
    scrollTop: element.scrollTop,
    scrollHeight: element.scrollHeight,
    maxScrollTop: element.scrollHeight - element.clientHeight,
  }));
  expect(before.scrollTop).toBeGreaterThan(0);
  await expect(archivedForty).toBeVisible();

  const search = page.getByTestId("task-panel-bots-search-input");
  await search.fill("no archived bot matches this");
  await expect(page.getByTestId("task-panel-bots-search-empty")).toBeVisible();
  await nextFrames(page, 2);
  const duringSearch = await scrollport.evaluate((element) => ({
    scrollTop: element.scrollTop,
    scrollHeight: element.scrollHeight,
    maxScrollTop: element.scrollHeight - element.clientHeight,
  }));
  expect(duringSearch.scrollHeight).toBeLessThan(before.scrollHeight);
  expect(duringSearch.scrollTop).toBeLessThan(before.scrollTop);

  await search.fill("");
  const firstArchived = page.getByTestId("task-panel-archived-bot-row").first();
  await expect(firstArchived).toBeVisible();
  await nextFrames(page, 2);
  const afterClear = await scrollport.evaluate((element) => ({
    scrollTop: element.scrollTop,
    scrollHeight: element.scrollHeight,
    maxScrollTop: element.scrollHeight - element.clientHeight,
  }));
  expect(afterClear.scrollHeight).toBeGreaterThan(duringSearch.scrollHeight);
  expect(afterClear.scrollTop).toBe(duringSearch.scrollTop);
  expect(afterClear.scrollTop).toBeLessThan(before.scrollTop);
});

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
  for (
    let top = 0;
    top <= (await scrollport.evaluate((element) => element.scrollHeight));
    top += 360
  ) {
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
      ) {
        return row;
      }
    }
  }
  throw new Error(`Archived bot ${id} never intersected the scrollport`);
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

async function alignBotBelowSearch(
  page: Page,
  scrollport: Locator,
  row: Locator,
): Promise<void> {
  const [scrollportBox, rowBox, searchBox] = await Promise.all([
    scrollport.boundingBox(),
    row.boundingBox(),
    scrollport.getByTestId("task-panel-bots-search-bar").boundingBox(),
  ]);
  if (scrollportBox === null || rowBox === null || searchBox === null) {
    throw new Error("the scrollport, Search bar or archived bot has no box");
  }
  await scrollport.evaluate(
    (element, adjustment) => {
      element.scrollTop += adjustment;
    },
    rowBox.y - searchBox.y - searchBox.height - 1,
  );
  await nextFrames(page, 2);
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

interface MountedArchivedRowBox {
  readonly chatId: string;
  readonly top: number;
  readonly bottom: number;
}

interface FirstFrameArchivedRows {
  readonly firstUncovered: SearchVisibleRow;
  readonly rows: ReadonlyArray<MountedArchivedRowBox>;
}

interface SearchVisibleRow {
  readonly chatId: string;
}

async function archivedRowBelowSearch(
  scrollport: Locator,
): Promise<SearchVisibleRow> {
  const row = await scrollport.evaluate((element) => {
    const searchBar = element.querySelector<HTMLElement>(
      '[data-testid="task-panel-bots-search-bar"]',
    );
    if (searchBar === null) return null;
    const searchBottom = searchBar.getBoundingClientRect().bottom;
    const visibleBottom =
      element.getBoundingClientRect().top +
      element.clientTop +
      element.clientHeight;
    const visible = Array.from(
      element.querySelectorAll<HTMLElement>(
        '[data-testid="task-panel-archived-bot-row"]',
      ),
    ).find((candidate) => {
      const box = candidate.getBoundingClientRect();
      return box.top >= searchBottom && box.top < visibleBottom;
    });
    if (visible === undefined) return null;
    return { chatId: visible.dataset.chatId ?? "" };
  });
  if (row === null || row.chatId.length === 0) {
    throw new Error("no archived bot begins below sticky Search");
  }
  return row;
}

async function setFontAndReadArchivedRowsOnNextFrame(
  scrollport: Locator,
  anchorChatId: string,
  targetChatId: string,
  fontSize: string,
): Promise<FirstFrameArchivedRows | null> {
  return scrollport.evaluate<
    FirstFrameArchivedRows | null,
    {
      readonly anchorChatId: string;
      readonly targetChatId: string;
      readonly fontSize: string;
    }
  >(
    (element, { anchorChatId: anchorId, targetChatId: targetId, fontSize }) =>
      new Promise<FirstFrameArchivedRows | null>((resolve) => {
        requestAnimationFrame(() => {
          document.documentElement.style.fontSize = fontSize;
          requestAnimationFrame(() => {
            const portTop = element.getBoundingClientRect().top;
            const searchBar = element.querySelector<HTMLElement>(
              '[data-testid="task-panel-bots-search-bar"]',
            );
            if (searchBar === null) {
              resolve(null);
              return;
            }
            const searchBottom =
              searchBar.getBoundingClientRect().bottom - portTop;
            const visibleBottom = element.clientTop + element.clientHeight;
            const rows = Array.from(
              element.querySelectorAll<HTMLElement>(
                '[data-testid="task-panel-archived-bot-row"]',
              ),
            ).map((row) => {
              const box = row.getBoundingClientRect();
              return {
                chatId: row.dataset.chatId ?? "",
                top: box.top - portTop,
                bottom: box.bottom - portTop,
              };
            });
            const anchorIndex = rows.findIndex(
              (row) => row.chatId === anchorId,
            );
            const targetIndex = rows.findIndex(
              (row) => row.chatId === targetId,
            );
            const topEdgeRow = rows.find(
              (row) => row.top >= searchBottom && row.top < visibleBottom,
            );
            resolve(
              anchorIndex < 0 ||
                targetIndex <= anchorIndex ||
                topEdgeRow === undefined
                ? null
                : {
                    firstUncovered: { chatId: topEdgeRow.chatId },
                    rows: rows.slice(anchorIndex, targetIndex + 1),
                  },
            );
          });
        });
      }),
    { anchorChatId, targetChatId, fontSize },
  );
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
      wheelAnchor?: TopEdgeRow | null;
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
      let viewportHitsVisible = true;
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
          const hit = document.elementFromPoint(x, y);
          if (
            hit === null ||
            !hit.checkVisibility({
              checkOpacity: true,
              checkVisibilityCSS: true,
            })
          )
            viewportHitsVisible = false;
          return (
            hit?.closest<HTMLElement>(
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
        viewportHitsVisible,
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
        const port = element.getBoundingClientRect();
        const top = port.top + element.clientTop;
        const row = Array.from(
          element.querySelectorAll<HTMLElement>(
            '[data-testid="task-panel-archived-bot-row"]',
          ),
        ).find((candidate) => {
          const box = candidate.getBoundingClientRect();
          return box.top <= top && box.bottom > top;
        });
        probe.wheelAnchor =
          row === undefined
            ? null
            : {
                chatId: row.dataset.chatId ?? "",
                relativeTop: row.getBoundingClientRect().top - port.top,
              };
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
    wheelAnchor: window.__taskPanelResizeProbe?.wheelAnchor ?? null,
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
  expect(frames.every((frame) => frame.viewportHitsVisible)).toBe(true);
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
  await page.evaluate(() => {
    document.documentElement.style.fontSize = "16px";
  });
  await nextFrames(page, 2);
  const wrapped = await scrollToBot(page, scrollport, 40);
  const [scrollportBox, wrappedBox] = await Promise.all([
    scrollport.boundingBox(),
    wrapped.boundingBox(),
  ]);
  if (scrollportBox === null || wrappedBox === null) {
    throw new Error("the wrapped archived row or scrollport has no box");
  }
  expect(wrappedBox.y + wrappedBox.height).toBeGreaterThan(scrollportBox.y);
  expect(wrappedBox.y).toBeLessThan(scrollportBox.y + scrollportBox.height);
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
  await alignBotBelowSearch(page, scrollport, wrapped);
  const settledNarrowGeometry = await scrollport.evaluate(
    (element, chatIds) => {
      const searchBar = element.querySelector<HTMLElement>(
        '[data-testid="task-panel-bots-search-bar"]',
      );
      const rows = Array.from(
        element.querySelectorAll<HTMLElement>(
          '[data-testid="task-panel-archived-bot-row"]',
        ),
      );
      const wrapping = rows.find((row) => row.dataset.chatId === chatIds[0]);
      const following = rows.find((row) => row.dataset.chatId === chatIds[1]);
      if (
        searchBar === null ||
        wrapping === undefined ||
        following === undefined
      )
        return null;
      const searchBottom = searchBar.getBoundingClientRect().bottom;
      const visibleBottom =
        element.getBoundingClientRect().top +
        element.clientTop +
        element.clientHeight;
      const wrappingBox = wrapping.getBoundingClientRect();
      const followingBox = following.getBoundingClientRect();
      return {
        searchBottom,
        visibleBottom,
        wrappingTop: wrappingBox.top,
        wrappingBottom: wrappingBox.bottom,
        wrappingHeight: wrappingBox.height,
        followingTop: followingBox.top,
      };
    },
    ["task-panel-resize-archived-040", "task-panel-resize-archived-041"],
  );
  if (settledNarrowGeometry === null) {
    throw new Error("the first narrowed visit did not mount both wrapped rows");
  }
  expect(settledNarrowGeometry.wrappingTop).toBeGreaterThanOrEqual(
    settledNarrowGeometry.searchBottom,
  );
  expect(settledNarrowGeometry.wrappingBottom).toBeLessThan(
    settledNarrowGeometry.visibleBottom,
  );
  expect(settledNarrowGeometry.wrappingBottom).toBeCloseTo(
    settledNarrowGeometry.followingTop,
    0,
  );
  const narrowHeight = settledNarrowGeometry.wrappingHeight;
  expect(narrowHeight).toBeGreaterThan(wideHeight);

  const wrapping = await scrollToBot(page, scrollport, 40);
  const following = await scrollToBot(page, scrollport, 41);
  await alignBotAtClientTop(page, scrollport, wrapping);
  const [portBeforeFontSize, wrappingBeforeFontSize, followingBeforeFontSize] =
    await Promise.all([
      scrollport.boundingBox(),
      wrapping.boundingBox(),
      following.boundingBox(),
    ]);
  if (
    portBeforeFontSize === null ||
    wrappingBeforeFontSize === null ||
    followingBeforeFontSize === null
  ) {
    throw new Error("the root-size wrapped rows have no boxes before resize");
  }
  expect(wrappingBeforeFontSize.height).toBeGreaterThan(wideHeight);
  expect(wrappingBeforeFontSize.y + wrappingBeforeFontSize.height).toBeCloseTo(
    followingBeforeFontSize.y,
    0,
  );
  const topRowBeforeFontSize = await archivedRowAtTopEdge(scrollport);
  const firstUncoveredBeforeFontSize = await archivedRowBelowSearch(scrollport);
  expect(firstUncoveredBeforeFontSize.chatId).toBe(
    "task-panel-resize-archived-041",
  );
  const firstRowsAfterFontSize = await setFontAndReadArchivedRowsOnNextFrame(
    scrollport,
    "task-panel-resize-archived-040",
    "task-panel-resize-archived-041",
    "15px",
  );
  try {
    if (firstRowsAfterFontSize === null) {
      throw new Error(
        "the wrapped row and visible follower must be mounted on the first frame",
      );
    }
    expect(firstRowsAfterFontSize.firstUncovered.chatId).toBe(
      firstUncoveredBeforeFontSize.chatId,
    );
    expect(firstRowsAfterFontSize.rows.map((row) => row.chatId)).toEqual([
      "task-panel-resize-archived-040",
      "task-panel-resize-archived-041",
    ]);
    expect(
      firstRowsAfterFontSize.rows[0].bottom -
        firstRowsAfterFontSize.rows[0].top,
    ).toBeLessThan(wrappingBeforeFontSize.height);
    for (
      let index = 1;
      index < firstRowsAfterFontSize.rows.length;
      index += 1
    ) {
      expect(firstRowsAfterFontSize.rows[index].top).toBeCloseTo(
        firstRowsAfterFontSize.rows[index - 1].bottom,
        0,
      );
    }
    await nextFrames(page, 3);
    const [portAfterFontSize, wrappedAfterBox, followingAfterBox] =
      await Promise.all([
        scrollport.boundingBox(),
        wrapping.boundingBox(),
        following.boundingBox(),
      ]);
    if (
      portAfterFontSize === null ||
      wrappedAfterBox === null ||
      followingAfterBox === null
    ) {
      throw new Error("the root-size wrapped rows have no boxes");
    }
    const topRowAfterFontSize = await archivedRowAtTopEdge(scrollport);
    expect(topRowAfterFontSize.chatId).toBe(topRowBeforeFontSize.chatId);
    expect(topRowAfterFontSize.relativeTop).toBeCloseTo(
      topRowBeforeFontSize.relativeTop,
      0,
    );
    expect(wrappedAfterBox.height).toBeLessThan(wrappingBeforeFontSize.height);
    expect(followingAfterBox.y).toBeCloseTo(
      wrappedAfterBox.y + wrappedAfterBox.height,
      0,
    );
    const wrappedWideRow = await scrollToBot(page, scrollport, 60);
    await alignBotBelowSearch(page, scrollport, wrappedWideRow);
    const topRowBeforeWideFont = await archivedRowBelowSearch(scrollport);
    expect(topRowBeforeWideFont.chatId).toBe("task-panel-resize-archived-060");
    const wrappedBeforeWideFont = await wrappedWideRow.boundingBox();
    if (wrappedBeforeWideFont === null) {
      throw new Error("the wrapped row has no box before the font change");
    }
    const firstFrameRows = await setFontAndReadArchivedRowsOnNextFrame(
      scrollport,
      topRowBeforeWideFont.chatId,
      "task-panel-resize-archived-061",
      "16px",
    );
    if (firstFrameRows === null) {
      throw new Error(
        "the first uncovered row and its follower must be mounted on the first frame",
      );
    }
    expect(firstFrameRows.firstUncovered.chatId).toBe(
      topRowBeforeWideFont.chatId,
    );
    expect(firstFrameRows.rows.map((row) => row.chatId)).toEqual([
      "task-panel-resize-archived-060",
      "task-panel-resize-archived-061",
    ]);
    expect(
      firstFrameRows.rows[0].bottom - firstFrameRows.rows[0].top,
    ).toBeGreaterThan(wrappedBeforeWideFont.height);
    expect(firstFrameRows.rows[1].top).toBeCloseTo(
      firstFrameRows.rows[0].bottom,
      0,
    );
    await nextFrames(page, 3);
    const topRowAfterWideFont = await archivedRowBelowSearch(scrollport);
    expect(topRowAfterWideFont.chatId).toBe(topRowBeforeWideFont.chatId);
    const mountedRows = await scrollport.evaluate(
      (element, { anchorChatId, targetChatId }) => {
        const scrollportTop = element.getBoundingClientRect().top;
        const rows = Array.from(
          element.querySelectorAll<HTMLElement>(
            '[data-testid="task-panel-archived-bot-row"]',
          ),
        ).map((row) => {
          const box = row.getBoundingClientRect();
          return {
            chatId: row.dataset.chatId ?? "",
            top: box.top - scrollportTop,
            bottom: box.bottom - scrollportTop,
          };
        });
        const anchorIndex = rows.findIndex(
          (row) => row.chatId === anchorChatId,
        );
        const targetIndex = rows.findIndex(
          (row) => row.chatId === targetChatId,
        );
        if (anchorIndex < 0 || targetIndex <= anchorIndex) return null;
        return rows.slice(anchorIndex, targetIndex + 1);
      },
      {
        anchorChatId: topRowAfterWideFont.chatId,
        targetChatId: "task-panel-resize-archived-070",
      },
    );
    if (mountedRows === null) {
      throw new Error(
        "the top anchor through archived row 070 must stay mounted",
      );
    }
    for (let index = 1; index < mountedRows.length; index += 1) {
      expect(mountedRows[index].top).toBeCloseTo(
        mountedRows[index - 1].bottom,
        0,
      );
    }
    const interveningHeight = mountedRows
      .slice(0, -1)
      .reduce((height, row) => height + row.bottom - row.top, 0);
    const targetRow = mountedRows[mountedRows.length - 1];
    expect(targetRow.top).toBeCloseTo(
      mountedRows[0].top + interveningHeight,
      0,
    );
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

for (const hidden of [false, true])
  test(`a font-only change invalidates offscreen heights with the list ${hidden ? "hidden" : "visible"}`, async ({
    page,
    browser,
  }) => {
    const control = await browser.newPage({
      viewport: { width: 420, height: 560 },
    });
    const prepare = async (
      target: Page,
      initialSize: string,
    ): Promise<Locator> => {
      const port = await open(target);
      await target.evaluate((size) => {
        document.documentElement.style.fontSize = size;
      }, initialSize);
      await nextFrames(target, 3);
      expect(
        await target.evaluate(
          () => getComputedStyle(document.documentElement).fontSize,
        ),
      ).toBe(initialSize);
      await port.evaluate((element) => {
        element.style.width = "240px";
        element.style.padding = "0px";
        element.style.overflowY = "scroll";
      });
      await nextFrames(target, 3);
      return port;
    };
    const moveToSeventy = async (
      target: Page,
      port: Locator,
    ): Promise<void> => {
      await port.evaluate((element) => {
        element.scrollTop = 70 * 48;
      });
      const row = target.locator(
        '[data-testid="task-panel-archived-bot-row"][data-chat-id="task-panel-resize-archived-070"]',
      );
      await expect(row).toHaveCount(1);
      await alignBotBelowSearch(target, port, row);
    };
    const changeFont = async (target: Page, port: Locator): Promise<void> => {
      if (hidden) {
        await port.evaluate((element) => {
          element.style.display = "none";
        });
        await nextFrames(target, 2);
      }
      await target.evaluate(() => {
        document.documentElement.style.fontSize = "15px";
      });
      if (hidden) {
        await nextFrames(target, 2);
        await port.evaluate((element) => {
          element.style.display = "";
        });
      }
      await nextFrames(target, 4);
    };
    try {
      const port = await prepare(page, "16px");
      const oldRow = await scrollToBot(page, port, 40);
      const oldHeight = await oldRow.evaluate(
        (element) => element.getBoundingClientRect().height,
      );
      expect(oldHeight).toBeGreaterThan(100);
      await moveToSeventy(page, port);
      await expect(oldRow).toHaveCount(0);
      const before = await archivedRowBelowSearch(port);
      expect(before.chatId).toBe("task-panel-resize-archived-070");
      const widthBefore = await port
        .getByTestId("task-panel-bots")
        .evaluate((element) => element.getBoundingClientRect().width);
      await changeFont(page, port);
      expect(
        await page.evaluate(
          () => getComputedStyle(document.documentElement).fontSize,
        ),
      ).toBe("15px");
      const after = await archivedRowBelowSearch(port);
      await expect(oldRow).toHaveCount(0);
      const widthAfter = await port
        .getByTestId("task-panel-bots")
        .evaluate((element) => element.getBoundingClientRect().width);
      expect(widthAfter).toBe(widthBefore);
      expect.soft(after.chatId).toBe(before.chatId);
      const changedTop = await port.evaluate((element) => element.scrollTop);

      const referencePort = await prepare(control, "16px");
      await moveToSeventy(control, referencePort);
      expect(
        await referencePort
          .getByTestId("task-panel-bots")
          .evaluate((element) => element.getBoundingClientRect().width),
      ).toBe(widthAfter);
      await expect(
        control.locator(
          '[data-testid="task-panel-archived-bot-row"][data-chat-id="task-panel-resize-archived-040"]',
        ),
      ).toHaveCount(0);
      await changeFont(control, referencePort);
      expect(
        await control.evaluate(
          () => getComputedStyle(document.documentElement).fontSize,
        ),
      ).toBe("15px");
      await expect(
        control.locator(
          '[data-testid="task-panel-archived-bot-row"][data-chat-id="task-panel-resize-archived-040"]',
        ),
      ).toHaveCount(0);
      const reference = await archivedRowBelowSearch(referencePort);
      expect.soft(reference.chatId).toBe(before.chatId);
      const referenceTop = await referencePort.evaluate(
        (element) => element.scrollTop,
      );
      const changedHeight = await port.evaluate(
        (element) => element.scrollHeight,
      );
      const referenceHeight = await referencePort.evaluate(
        (element) => element.scrollHeight,
      );
      expect.soft(Math.abs(changedHeight - referenceHeight)).toBeLessThan(20);
      expect(Math.abs(changedTop - referenceTop)).toBeLessThan(20);
    } finally {
      await control.close();
    }
  });

test("a suspended width change invalidates offscreen sizes", async ({
  page,
  browser,
}) => {
  const control = await browser.newPage({
    viewport: { width: 420, height: 560 },
  });
  const prepare = async (target: Page): Promise<Locator> => {
    const port = await open(target);
    await target.evaluate(() => {
      document.documentElement.style.fontSize = "16px";
    });
    await port.evaluate((element) => {
      element.style.width = "220px";
      element.style.padding = "0px";
      element.style.overflowY = "scroll";
    });
    await nextFrames(target, 3);
    expect(
      await target.evaluate(
        () => getComputedStyle(document.documentElement).fontSize,
      ),
    ).toBe("16px");
    return port;
  };
  const position = async (target: Page, port: Locator): Promise<void> => {
    await port.evaluate((element) => {
      element.scrollTop = 70 * 48;
    });
    const row = target.locator(
      '[data-testid="task-panel-archived-bot-row"][data-chat-id="task-panel-resize-archived-070"]',
    );
    await expect(row).toHaveCount(1);
    await alignBotBelowSearch(target, port, row);
  };
  const change = async (
    target: Page,
    port: Locator,
  ): Promise<{ readonly top: number; readonly max: number }> => {
    await target.evaluate(() => window.__botsResizeSuspense?.suspend());
    await expect(target.getByTestId("suspended-bots")).toBeVisible();
    await nextFrames(target, 2);
    const hidden = await port.evaluate((element) => ({
      top: element.scrollTop,
      max: element.scrollHeight - element.clientHeight,
    }));
    expect(hidden.top).toBeLessThanOrEqual(hidden.max + 0.5);
    await port.evaluate((element) => {
      element.style.width = "320px";
    });
    await target.evaluate(() => window.__botsResizeSuspense?.resume());
    await expect(target.getByTestId("suspended-bots")).toHaveCount(0);
    await nextFrames(target, 4);
    return hidden;
  };
  try {
    const port = await prepare(page);
    const oldRow = await scrollToBot(page, port, 40);
    expect(
      await oldRow.evaluate(
        (element) => element.getBoundingClientRect().height,
      ),
    ).toBeGreaterThan(100);
    await position(page, port);
    await expect(oldRow).toHaveCount(0);
    expect((await archivedRowBelowSearch(port)).chatId).toBe(
      "task-panel-resize-archived-070",
    );
    const narrowWidth = await port
      .getByTestId("task-panel-bots")
      .evaluate((element) => element.getBoundingClientRect().width);
    const reference = await prepare(control);
    await position(control, reference);
    expect((await archivedRowBelowSearch(reference)).chatId).toBe(
      "task-panel-resize-archived-070",
    );
    await expect(
      control.locator(
        '[data-testid="task-panel-archived-bot-row"][data-chat-id="task-panel-resize-archived-040"]',
      ),
    ).toHaveCount(0);
    const topBeforeHide = await port.evaluate((element) => element.scrollTop);
    const hidden = await change(page, port);
    expect(hidden.max).toBeLessThan(topBeforeHide);
    expect(hidden.top).toBeLessThan(topBeforeHide);
    const referenceHidden = await change(control, reference);
    expect(hidden).toEqual(referenceHidden);
    await expect(oldRow).toHaveCount(0);
    const wideWidth = await port
      .getByTestId("task-panel-bots")
      .evaluate((element) => element.getBoundingClientRect().width);
    expect(wideWidth).toBeGreaterThan(narrowWidth);
    expect(wideWidth).toBe(
      await reference
        .getByTestId("task-panel-bots")
        .evaluate((element) => element.getBoundingClientRect().width),
    );
    expect(
      await page.evaluate(
        () => getComputedStyle(document.documentElement).fontSize,
      ),
    ).toBe("16px");
    expect(
      await control.evaluate(
        () => getComputedStyle(document.documentElement).fontSize,
      ),
    ).toBe("16px");
    expect((await archivedRowBelowSearch(port)).chatId).toBe(
      (await archivedRowBelowSearch(reference)).chatId,
    );
    const changedTop = await port.evaluate((element) => element.scrollTop);
    const referenceTop = await reference.evaluate(
      (element) => element.scrollTop,
    );
    expect(Math.abs(changedTop - referenceTop)).toBeLessThan(20);
    await expect(
      control.locator(
        '[data-testid="task-panel-archived-bot-row"][data-chat-id="task-panel-resize-archived-040"]',
      ),
    ).toHaveCount(0);
    const changedHeight = await port.evaluate(
      (element) => element.scrollHeight,
    );
    const referenceHeight = await reference.evaluate(
      (element) => element.scrollHeight,
    );
    expect(Math.abs(changedHeight - referenceHeight)).toBeLessThan(20);
  } finally {
    await control.close();
  }
});

test("a suspended width change preserves an unclamped archived row anchor", async ({
  page,
}) => {
  const port = await open(page);
  await page.evaluate(() => {
    document.documentElement.style.fontSize = "16px";
  });
  await port.evaluate((element) => {
    element.style.width = "220px";
    element.style.padding = "0px";
    element.style.overflowY = "scroll";
    const spacer = document.createElement("div");
    spacer.style.height = "8000px";
    element.append(spacer);
  });
  await nextFrames(page, 3);
  const row = await scrollToBot(page, port, 70);
  await alignBotBelowSearch(page, port, row);
  const before = {
    row: await archivedRowBelowSearch(port),
    relativeTop: await relativeTop(port, row),
    geometry: await port.evaluate((element) => ({
      top: element.scrollTop,
      max: element.scrollHeight - element.clientHeight,
      height: element.clientHeight,
      width: element.clientWidth,
    })),
  };
  expect(before.row.chatId).toBe("task-panel-resize-archived-070");
  expect(before.geometry.top).toBeGreaterThan(0);
  expect(before.geometry.max).toBeGreaterThan(before.geometry.top + 100);

  await page.evaluate(() => window.__botsResizeSuspense?.suspend());
  await expect(page.getByTestId("suspended-bots")).toBeVisible();
  await port.evaluate((element) => {
    element.style.width = "320px";
  });
  await nextFrames(page, 2);
  const hidden = await port.evaluate((element) => ({
    top: element.scrollTop,
    max: element.scrollHeight - element.clientHeight,
    height: element.clientHeight,
    width: element.clientWidth,
  }));
  expect(hidden.max).toBeGreaterThan(before.geometry.top + 100);
  expect(hidden.top).toBeCloseTo(before.geometry.top, 0);
  expect(hidden.height).toBe(before.geometry.height);
  expect(hidden.width).toBeGreaterThan(before.geometry.width);

  await page.evaluate(() => window.__botsResizeSuspense?.resume());
  await expect(page.getByTestId("suspended-bots")).toHaveCount(0);
  await expect(row).toHaveCount(1);
  await nextFrames(page, 4);
  expect((await archivedRowBelowSearch(port)).chatId).toBe(before.row.chatId);
  expect(await relativeTop(port, row)).toBeCloseTo(before.relativeTop, 0);
  expect(await port.evaluate((element) => element.clientHeight)).toBe(
    before.geometry.height,
  );
});

test("a new scroll to the former end during shrink keeps that position", async ({
  page,
}) => {
  const port = await open(page);
  await port.evaluate((element) => {
    element.style.width = "220px";
  });
  await nextFrames(page, 3);
  await scrollToBot(page, port, 89);
  const oldEnd = await port.evaluate((element) => {
    element.scrollTop = element.scrollHeight;
    return element.scrollHeight - element.clientHeight;
  });
  await nextFrames(page, 2);
  await port.evaluate((element, max) => {
    element.scrollTop = max - 80;
  }, oldEnd);
  await nextFrames(page, 2);
  expect(
    await port.evaluate(
      (element) =>
        element.scrollHeight - element.clientHeight - element.scrollTop,
    ),
  ).toBeGreaterThan(75);
  const input = await port.evaluate((element, max) => {
    element.style.width = "320px";
    element.style.height = "120px";
    element.scrollTop = max;
    const box = element.getBoundingClientRect();
    const edge = box.top + element.clientTop;
    const row = Array.from(
      element.querySelectorAll<HTMLElement>(
        '[data-testid="task-panel-archived-bot-row"]',
      ),
    ).find((candidate) => {
      const rect = candidate.getBoundingClientRect();
      return rect.top <= edge && rect.bottom > edge;
    });
    return {
      top: element.scrollTop,
      remaining:
        element.scrollHeight - element.clientHeight - element.scrollTop,
      row:
        row === undefined
          ? null
          : {
              chatId: row.dataset.chatId ?? "",
              relativeTop: row.getBoundingClientRect().top - box.top,
            },
    };
  }, oldEnd);
  expect(input.top).toBeCloseTo(oldEnd, 0);
  expect(input.remaining).toBeGreaterThan(100);
  expect(input.row?.chatId).toBeTruthy();
  await nextFrames(page, 4);
  const remaining = await port.evaluate(
    (element) =>
      element.scrollHeight - element.clientHeight - element.scrollTop,
  );
  expect(remaining).toBeGreaterThan(1);
  const settled = await archivedRowAtTopEdge(port);
  expect(settled.chatId).toBe(input.row?.chatId);
  expect(settled.relativeTop).toBeCloseTo(input.row?.relativeTop ?? NaN, 0);
});

test("a compensated row resize keeps the end through a later viewport shrink", async ({
  page,
}) => {
  const port = await open(page);
  await port.evaluate((element) => {
    element.style.width = "220px";
  });
  await nextFrames(page, 3);
  await scrollToBot(page, port, 89);
  await port.evaluate((element) => {
    element.scrollTop = element.scrollHeight;
  });
  await nextFrames(page, 3);
  const key = await port.evaluate((element) => {
    const top = element.getBoundingClientRect().top + element.clientTop;
    const above = Array.from(
      element.querySelectorAll<HTMLElement>("[data-row-key]"),
    )
      .filter((row) => {
        const box = row.getBoundingClientRect();
        return box.bottom <= top - 1 && box.height >= 40 && box.height <= 60;
      })
      .sort(
        (a, b) =>
          b.getBoundingClientRect().bottom - a.getBoundingClientRect().bottom,
      );
    return above[0]?.dataset.rowKey ?? null;
  });
  expect(key).not.toBeNull();
  const shell = port.locator(`[data-row-key="${key}"]`);
  await expect(shell).toHaveCount(1);
  const originalHeight = await shell.evaluate(
    (element) => element.getBoundingClientRect().height,
  );
  await shell.evaluate((element, height) => {
    element.style.height = `${String(height + 100)}px`;
  }, originalHeight);
  await nextFrames(page, 4);
  await port.evaluate((element) => {
    element.scrollTop = element.scrollHeight;
  });
  await nextFrames(page, 3);
  const before = await port.evaluate((element) => ({
    top: element.scrollTop,
    remaining: element.scrollHeight - element.clientHeight - element.scrollTop,
  }));
  expect(before.remaining).toBeLessThanOrEqual(0.5);
  expect(
    await shell.evaluate((element) => {
      const port = element.closest<HTMLElement>(
        '[data-testid="task-panel-bots-scrollport"]',
      );
      return (
        port !== null &&
        element.getBoundingClientRect().bottom <=
          port.getBoundingClientRect().top + port.clientTop
      );
    }),
  ).toBe(true);
  await port.evaluate((element) => {
    const original = element.scrollTo.bind(element);
    const descriptor = Object.getOwnPropertyDescriptor(element, "scrollTo");
    window.__botsCompensationWrites = [];
    window.__botsResizeResetDelivered = false;
    // Replay the current position to arm the real scroll-stop callback.
    // Hold just that dispatch's timer until compensation has moved the port
    // and the browser has yet to deliver its scroll event.
    const browser: Window = window;
    const timerDescriptor = Object.getOwnPropertyDescriptor(
      browser,
      "setTimeout",
    );
    const resets: Array<() => void> = [];
    try {
      browser.setTimeout = (
        handler: TimerHandler,
        _delay: number | undefined,
        ...args: unknown[]
      ) => {
        if (typeof handler !== "function")
          throw new Error("Expected a scroll-stop callback");
        resets.push(() => {
          Reflect.apply(handler, browser, args);
          window.__botsResizeResetDelivered = true;
        });
        return -resets.length;
      };
      element.dispatchEvent(new Event("scroll"));
    } finally {
      if (timerDescriptor === undefined)
        Reflect.deleteProperty(browser, "setTimeout");
      else Object.defineProperty(browser, "setTimeout", timerDescriptor);
    }
    if (resets.length !== 1)
      throw new Error("Expected one scroll-stop callback");
    Object.defineProperty(element, "scrollTo", {
      configurable: true,
      value: (options: ScrollToOptions) => {
        const before = element.scrollTop;
        window.__botsCompensationWrites?.push({
          before,
          target: options.top ?? null,
        });
        original(options);
        if (options.top !== undefined && options.top < before - 50) {
          const reset = resets.pop();
          if (reset !== undefined) queueMicrotask(reset);
        }
      },
    });
    window.__botsCompensationRestore = () => {
      if (descriptor === undefined) Reflect.deleteProperty(element, "scrollTo");
      else Object.defineProperty(element, "scrollTo", descriptor);
    };
  });
  await shell.evaluate((element, height) => {
    element.style.height = `${String(height)}px`;
  }, originalHeight);
  await expect
    .poll(() => port.evaluate((element) => element.scrollTop))
    .toBeLessThan(before.top - 50);
  await nextFrames(page, 3);
  expect(await page.evaluate(() => window.__botsResizeResetDelivered)).toBe(
    true,
  );
  const writes = await page.evaluate(
    () => window.__botsCompensationWrites ?? [],
  );
  expect(
    writes.some(
      (write) => write.target !== null && write.target < write.before - 50,
    ),
  ).toBe(true);
  await page.evaluate(() => {
    const restore = window.__botsCompensationRestore;
    if (restore === undefined)
      throw new Error("scrollTo descriptor was not captured");
    restore();
    delete window.__botsCompensationRestore;
  });
  expect(
    await port.evaluate(
      (element) =>
        element.scrollHeight - element.clientHeight - element.scrollTop,
    ),
  ).toBeLessThanOrEqual(0.5);
  const heightBeforeReflow = await port.evaluate(
    (element) => element.scrollHeight,
  );
  await port.evaluate((element) => {
    element.style.width = "230px";
    element.style.height = "120px";
    document.documentElement.style.fontSize = "24px";
  });
  await nextFrames(page, 4);
  expect(
    await port.evaluate((element) => element.scrollHeight),
  ).toBeGreaterThan(heightBeforeReflow);
  expect(
    await port.evaluate(
      (element) =>
        element.scrollHeight - element.clientHeight - element.scrollTop,
    ),
  ).toBeLessThanOrEqual(0.5);
});

test("widening while the viewport shrinks keeps the archive at the bottom", async ({
  page,
}) => {
  const scrollport = await open(page);
  await scrollport.evaluate((element) => {
    element.style.width = "220px";
  });
  await nextFrames(page, 3);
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
  const beforeWheel = await scrollport.evaluate((element) => element.scrollTop);
  const bounds = await scrollport.boundingBox();
  if (bounds === null) throw new Error("the Bots scrollport has no box");
  await page.mouse.move(
    bounds.x + bounds.width / 2,
    bounds.y + bounds.height - 20,
  );
  await wheelsDelivered(page, [{ deltaX: 0, deltaY: 120 }], 0);
  await nextFrames(page, 2);
  expect(await scrollport.evaluate((element) => element.scrollTop)).toBeCloseTo(
    beforeWheel,
    0,
  );
  const replay = await scrollport.evaluate((element) => {
    const top = element.scrollTop;
    element.style.width = "320px";
    element.style.height = "120px";
    element.dispatchEvent(new Event("scroll"));
    return { before: top, after: element.scrollTop };
  });
  expect(replay.after).toBeCloseTo(replay.before, 0);
  await nextFrames(page, 4);
  const remaining = await scrollport.evaluate(
    (element) =>
      element.scrollHeight - element.clientHeight - element.scrollTop,
  );
  expect(remaining).toBeLessThanOrEqual(0.5);
});

test("widening while the viewport shrinks keeps an off-bottom row in view", async ({
  page,
}) => {
  const scrollport = await open(page);
  await scrollport.evaluate((element) => {
    element.style.width = "220px";
  });
  await nextFrames(page, 3);
  const row = await scrollToBot(page, scrollport, 60);
  await alignBotAtClientTop(page, scrollport, row);
  const before = await archivedRowAtTopEdge(scrollport);
  await scrollport.evaluate((element) => {
    element.style.width = "320px";
    element.style.height = "120px";
  });
  await nextFrames(page, 4);
  const after = await archivedRowAtTopEdge(scrollport);
  expect(after.chatId).toBe(before.chatId);
  expect(after.relativeTop).toBeCloseTo(before.relativeTop, 0);
  expect(
    await scrollport.evaluate(
      (element) =>
        element.scrollHeight - element.clientHeight - element.scrollTop,
    ),
  ).toBeGreaterThan(1);
});

test("widening while the viewport grows keeps the archive at the bottom", async ({
  page,
}) => {
  const scrollport = await open(page);
  await scrollport.evaluate((element) => {
    element.style.width = "220px";
    element.style.height = "120px";
  });
  await nextFrames(page, 3);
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
  await nextFrames(page, 2);
  await scrollport.evaluate((element) => {
    element.style.width = "320px";
    element.style.height = "460px";
  });
  await nextFrames(page, 4);
  expect(
    await scrollport.evaluate(
      (element) =>
        element.scrollHeight - element.clientHeight - element.scrollTop,
    ),
  ).toBeLessThanOrEqual(0.5);
});

test("a live bottom reached as the viewport shrinks remains at the bottom through reflow", async ({
  page,
}) => {
  const scrollport = await open(page);
  await scrollport.evaluate((element) => {
    element.style.width = "220px";
  });
  await nextFrames(page, 3);
  await scrollToBot(page, scrollport, 89);
  const before = await scrollport.evaluate((element) => {
    element.style.width = "230px";
    element.style.height = "120px";
    document.documentElement.style.fontSize = "24px";
    element.scrollTop = element.scrollHeight;
    return {
      remaining:
        element.scrollHeight - element.clientHeight - element.scrollTop,
      height: element.scrollHeight,
    };
  });
  expect(before.remaining).toBeLessThanOrEqual(0.5);
  await nextFrames(page, 4);
  const after = await scrollport.evaluate((element) => ({
    remaining: element.scrollHeight - element.clientHeight - element.scrollTop,
    height: element.scrollHeight,
  }));
  expect(after.height).toBeGreaterThan(before.height);
  expect(after.remaining).toBeLessThanOrEqual(0.5);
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

test("widening a wrapped archived row keeps visible hit-testable rows on every sampled frame", async ({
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
  const visibleFrames = [
    ...frames.observerFrames,
    ...frames.frames.slice(frames.observerAfterRafCount),
  ];
  expect(visibleFrames.every((frame) => frame.anchorIntersects)).toBe(true);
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

test("active scrolling during widening keeps sampled viewport rows visible and hit-testable", async ({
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
  await wheelsDelivered(page, [], 0);
  const wheelsBeforeResize = await page.evaluate(
    () => window.__wheelsSeen ?? 0,
  );

  const probe = await widenAndObserveFrames(page, scrollport, {
    anchorChatId: "task-panel-resize-archived-040",
    scrollDelta: 140,
    forceClassicScrollbar: false,
  });
  expectEveryFrameToRetainRows(probe);
  expect(await page.evaluate(() => window.__wheelsSeen ?? 0)).toBe(
    wheelsBeforeResize + 1,
  );
  expect(probe.scrollTopAtWidthChange).not.toBeNull();
  expect(probe.scrollTopAtWidthChange).toBeGreaterThan(beforeScrollTop + 80);
  expect(probe.frames.at(-1)?.scrollTop).toBeGreaterThan(beforeScrollTop + 80);
  if (probe.wheelAnchor === null || probe.wheelAnchor.chatId.length === 0)
    throw new Error("no row crossed the top edge when the wheel scrolled");
  const settled = await archivedRowAtTopEdge(scrollport);
  expect(settled.chatId).toBe(probe.wheelAnchor.chatId);
  expect(settled.relativeTop).toBeCloseTo(probe.wheelAnchor.relativeTop, 0);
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
  const controlGutter = await page.evaluate(() => {
    const style = document.createElement("style");
    style.textContent = `
      [data-scrollbar-control]::-webkit-scrollbar { display: block !important; width: 16px !important; }
      [data-scrollbar-control]::-webkit-scrollbar-track { background: white !important; }
      [data-scrollbar-control]::-webkit-scrollbar-thumb { background: black !important; }
    `;
    const control = document.createElement("div");
    control.setAttribute("data-scrollbar-control", "");
    control.setAttribute("data-native-scrollbar", "");
    Object.assign(control.style, {
      position: "fixed",
      top: "0",
      right: "0",
      width: "100px",
      height: "100px",
      overflowY: "scroll",
      visibility: "visible",
      background: "white",
    });
    const content = document.createElement("div");
    content.style.height = "200px";
    control.append(content);
    document.head.append(style);
    document.body.append(control);
    const gutter = control.offsetWidth - control.clientWidth;
    control.remove();
    style.remove();
    return gutter;
  });
  test.skip(controlGutter <= 0, "the browser uses overlay scrollbars");
  expect(controlGutter).toBe(16);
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
  expectEveryFrameToRetainRows(probe);
  expect(firstResizeObserverSample.width).toBe(540);
  expect(firstResizeObserverSample.scrollbarWidth).toBeGreaterThan(0);
  expect(firstResizeObserverSample.contentWidth).toBeLessThan(
    firstResizeObserverSample.width,
  );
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

test("the same scrolled bot is under the pointer in every picture on return", async ({
  page,
}) => {
  const port = await open(page);
  const bot = await scrollToBot(page, port, 40);
  await alignBotBelowSearch(page, port, bot);
  const box = await bot.boundingBox();
  if (box === null) throw new Error("missing scroll anchor");
  const id = await bot.getAttribute("data-chat-id");
  const point = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  expect(
    await page.evaluate(
      ({ x, y }) =>
        document
          .elementFromPoint(x, y)
          ?.closest("[data-chat-id]")
          ?.getAttribute("data-chat-id"),
      point,
    ),
  ).toBe(id);
  // Schedule the virtualizer’s idle read while visible, then keep it
  // covered through that read even on a high refresh rate display.
  await page.clock.install();
  await port.evaluate((el) => {
    el.dispatchEvent(new Event("scroll"));
    el.style.display = "none";
  });
  await nextFrames(page, 5);
  await page.clock.fastForward(200);
  const pictures = await port.evaluate(async (el, { x, y }) => {
    el.style.display = "";
    const frames = [];
    for (let i = 0; i < 5; i++) {
      await new Promise<void>((resolve) =>
        requestAnimationFrame(() => resolve()),
      );
      const row = document.elementFromPoint(x, y)?.closest("[data-chat-id]");
      frames.push({
        id: row?.getAttribute("data-chat-id"),
        top: row?.getBoundingClientRect().top,
      });
    }
    return frames;
  }, point);
  for (const picture of pictures) {
    expect(picture.id, JSON.stringify(pictures)).toBe(id);
    expect(picture.top).toBeCloseTo(box.y, 0);
  }
});

test("hiding after an idle read keeps the compensated window until its scroll event", async ({
  page,
}) => {
  const port = await open(page);
  const bot = await scrollToBot(page, port, 40);
  await alignBotBelowSearch(page, port, bot);
  const mounted = () =>
    port
      .getByTestId("task-panel-archived-bot-row")
      .evaluateAll((rows) =>
        rows.map((row) => row.getAttribute("data-chat-id")),
      );
  await page.clock.install();
  const before = await mounted();
  await port.evaluate((el) => {
    // Start the idle timer. Model a compensation write and hold its native
    // event so the idle reader is the first to report the new position.
    el.dispatchEvent(new Event("scroll"));
    el.addEventListener(
      "scroll",
      (event) => {
        if (event.isTrusted) event.stopImmediatePropagation();
      },
      { capture: true, once: true },
    );
    el.scrollTop += 320;
  });
  await page.clock.fastForward(200);
  await nextFrames(page, 2);
  const compensated = await mounted();
  expect(compensated).not.toEqual(before);
  await port.evaluate((el) => {
    el.style.display = "none";
    el.dispatchEvent(new Event("scroll"));
  });
  await nextFrames(page, 2);
  expect(await mounted()).toEqual(compensated);
});
