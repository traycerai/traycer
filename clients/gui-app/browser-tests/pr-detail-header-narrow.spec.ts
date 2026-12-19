import { expect, test, type Locator, type Page } from "@playwright/test";

import { boxOf, fixture, nextFrames, type Box } from "./support/fixtures.ts";

// Real-layout regression for `PrDetailHeader` inside `PrDetailBody`'s `px-6`
// shell (`src/__tests__/browser/pr-detail-header-narrow.tsx`). At a narrow
// split-pane width (270px), the utility cluster must wrap onto a second line
// below `<h1>` so the title keeps the usable inner width instead of crushing
// to one letter per line; at a wide pane width (800px), both stay on one row.

const TITLE = "Fix narrow PR header wrapping on split panes";
const FIXED_NOW = new Date("2026-06-15T12:00:00Z");

test.use({
  viewport: { width: 1280, height: 720 },
  locale: "en-US",
  timezoneId: "UTC",
});

interface OverflowMetrics {
  readonly scrollWidth: number;
  readonly clientWidth: number;
}

interface TitleWrapMetrics {
  readonly lineHeight: number;
  readonly wordLineCounts: Readonly<Record<string, number>>;
}

interface HeaderBoxes {
  readonly column: Box;
  readonly heading: Box;
  readonly utils: Box;
  readonly refresh: Box;
}

async function openFixture(page: Page, query: string): Promise<void> {
  await page.clock.setFixedTime(FIXED_NOW);
  await page.goto(`${fixture("pr-detail-header-narrow")}?${query}`);
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
  await expect(page.getByTestId("pr-detail-staleness")).toContainText(
    /^Updated /,
  );
  await expect(page.getByTestId("pr-detail-github-link")).toBeVisible();
  await expect(page.getByTestId("pr-detail-refresh")).toBeVisible();
  await nextFrames(page, 2);
}

async function readOverflow(locator: Locator): Promise<OverflowMetrics> {
  return locator.evaluate((element) => ({
    scrollWidth: element.scrollWidth,
    clientWidth: element.clientWidth,
  }));
}

async function expectNoHorizontalOverflow(
  page: Page,
  headerRow: Locator,
  utilsCluster: Locator,
): Promise<void> {
  const targets: readonly (readonly [string, Locator])[] = [
    ["pane", page.getByTestId("pr-detail-pane")],
    ["shell", page.getByTestId("pr-detail-shell")],
    ["headerRow", headerRow],
    ["utilsCluster", utilsCluster],
  ];
  for (const [label, locator] of targets) {
    const metrics = await readOverflow(locator);
    expect(
      metrics.scrollWidth,
      `${label} horizontal overflow (scrollWidth=${String(metrics.scrollWidth)}, clientWidth=${String(metrics.clientWidth)})`,
    ).toBeLessThanOrEqual(metrics.clientWidth);
  }
}

async function measureBoxes(page: Page): Promise<{
  readonly headerRow: Locator;
  readonly utilsCluster: Locator;
  readonly boxes: HeaderBoxes;
}> {
  const column = page.getByTestId("pr-detail-column");
  const heading = page.getByRole("heading", { level: 1 });
  const refresh = page.getByTestId("pr-detail-refresh");
  const utilsCluster = refresh.locator("..");
  const headerRow = heading.locator("..");

  const [columnBox, headingBox, utilsBox, refreshBox] = await Promise.all([
    boxOf(column),
    boxOf(heading),
    boxOf(utilsCluster),
    boxOf(refresh),
  ]);

  return {
    headerRow,
    utilsCluster,
    boxes: {
      column: columnBox,
      heading: headingBox,
      utils: utilsBox,
      refresh: refreshBox,
    },
  };
}

/**
 * Counts how many visual line fragments each word of the PR title occupies
 * inside `<h1>`. A crushed `<h1>` splits normal words across multiple lines.
 */
async function measureTitleWordWrapping(
  heading: Locator,
  words: readonly string[],
): Promise<TitleWrapMetrics> {
  return heading.evaluate((element, targetWords) => {
    const lineHeight = Number.parseFloat(getComputedStyle(element).lineHeight);
    const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
    const titleNodes: Text[] = [];
    let current = walker.nextNode();
    while (current !== null) {
      if (
        current instanceof Text &&
        current.parentElement === element &&
        current.data.trim().length > 0
      ) {
        titleNodes.push(current);
      }
      current = walker.nextNode();
    }
    const wordLineCounts: Record<string, number> = {};
    for (const word of targetWords) {
      let rects = 0;
      for (const textNode of titleNodes) {
        const index = textNode.data.indexOf(word);
        if (index === -1) continue;
        const range = document.createRange();
        range.setStart(textNode, index);
        range.setEnd(textNode, index + word.length);
        // Deduplicate rects sharing the same visual line box (same y within 1px).
        const lines: number[] = [];
        for (const rect of Array.from(range.getClientRects())) {
          if (rect.width === 0 && rect.height === 0) continue;
          if (!lines.some((lineY) => Math.abs(lineY - rect.top) <= 1)) {
            lines.push(rect.top);
          }
        }
        rects = lines.length;
        break;
      }
      wordLineCounts[word] = rects;
    }
    return { lineHeight, wordLineCounts };
  }, words);
}

test("at 270px, the utility cluster wraps below the title so h1 keeps the usable width", async ({
  page,
}) => {
  await openFixture(page, "width=270");
  await expect(page.getByTestId("pr-detail-staleness")).toHaveText(
    "Updated 2m ago",
  );
  const { headerRow, utilsCluster, boxes } = await measureBoxes(page);

  // 270px pane minus px-6 (24px each side) leaves 222px of usable inner column width.
  expect(boxes.column.width).toBeCloseTo(222, 0);
  expect(boxes.heading.width).toBeGreaterThanOrEqual(190);
  expect(boxes.heading.x).toBeGreaterThanOrEqual(boxes.column.x - 0.5);
  expect(boxes.heading.x + boxes.heading.width).toBeLessThanOrEqual(
    boxes.column.x + boxes.column.width + 0.5,
  );

  // Multi-word title wraps at word boundaries rather than one letter per line.
  const heading = page.getByRole("heading", { level: 1 });
  const words = TITLE.split(" ");
  const wrap = await measureTitleWordWrapping(heading, words);
  for (const word of words) {
    expect(wrap.wordLineCounts[word], `line count for "${word}"`).toBe(1);
  }
  expect(boxes.heading.height).toBeLessThanOrEqual(wrap.lineHeight * 4 + 2);

  // Utility cluster wraps onto a second row beneath <h1> inside the inner column.
  expect(boxes.utils.y).toBeGreaterThanOrEqual(
    boxes.heading.y + boxes.heading.height - 1,
  );
  expect(boxes.utils.x).toBeGreaterThanOrEqual(boxes.column.x - 0.5);
  expect(boxes.utils.x + boxes.utils.width).toBeLessThanOrEqual(
    boxes.column.x + boxes.column.width + 0.5,
  );
  expect(boxes.refresh.x + boxes.refresh.width).toBeLessThanOrEqual(
    boxes.column.x + boxes.column.width + 0.5,
  );

  await expectNoHorizontalOverflow(page, headerRow, utilsCluster);
});

test("at 270px with a pause notice and long timestamp, staleness truncates without overflowing", async ({
  page,
}) => {
  await openFixture(page, "width=270&notice=1&stale=1");
  await expect(page.getByTestId("pr-source-notice")).toBeVisible();
  await expect(page.getByTestId("pr-detail-staleness")).toHaveText(
    "Updated Sep 28, 2025",
  );
  const { headerRow, utilsCluster, boxes } = await measureBoxes(page);

  expect(boxes.column.width).toBeCloseTo(222, 0);
  expect(boxes.heading.width).toBeGreaterThanOrEqual(190);
  expect(boxes.heading.x).toBeGreaterThanOrEqual(boxes.column.x - 0.5);
  expect(boxes.heading.x + boxes.heading.width).toBeLessThanOrEqual(
    boxes.column.x + boxes.column.width + 0.5,
  );
  expect(boxes.utils.y).toBeGreaterThanOrEqual(
    boxes.heading.y + boxes.heading.height - 1,
  );
  expect(boxes.utils.x).toBeGreaterThanOrEqual(boxes.column.x - 0.5);
  expect(boxes.utils.x + boxes.utils.width).toBeLessThanOrEqual(
    boxes.column.x + boxes.column.width + 0.5,
  );
  expect(boxes.refresh.x + boxes.refresh.width).toBeLessThanOrEqual(
    boxes.column.x + boxes.column.width + 0.5,
  );

  // The staleness label truncates inside the capped utility cluster rather than
  // pushing the cluster past the inner column width.
  const stalenessSpan = page.getByTestId("pr-detail-staleness").locator("..");
  const stalenessOverflow = await readOverflow(stalenessSpan);
  expect(stalenessOverflow.scrollWidth).toBeGreaterThan(
    stalenessOverflow.clientWidth,
  );

  await expectNoHorizontalOverflow(page, headerRow, utilsCluster);
});

test("at 800px, the title and utility cluster stay on one row", async ({
  page,
}) => {
  await openFixture(page, "width=800");
  await expect(page.getByTestId("pr-detail-staleness")).toHaveText(
    "Updated 2m ago",
  );
  const { headerRow, utilsCluster, boxes } = await measureBoxes(page);

  // max-w-3xl (768px) minus px-6 (48px) leaves 720px of inner column width.
  expect(boxes.column.width).toBeCloseTo(720, 0);
  expect(boxes.heading.x).toBeGreaterThanOrEqual(boxes.column.x - 0.5);

  // Utility cluster sits to the right of <h1> on the same horizontal band.
  expect(boxes.utils.x).toBeGreaterThanOrEqual(
    boxes.heading.x + boxes.heading.width,
  );
  expect(boxes.utils.y).toBeLessThan(boxes.heading.y + boxes.heading.height);
  expect(boxes.heading.y).toBeLessThan(boxes.utils.y + boxes.utils.height);
  expect(boxes.utils.x + boxes.utils.width).toBeLessThanOrEqual(
    boxes.column.x + boxes.column.width + 0.5,
  );
  expect(boxes.refresh.x + boxes.refresh.width).toBeLessThanOrEqual(
    boxes.column.x + boxes.column.width + 0.5,
  );

  await expectNoHorizontalOverflow(page, headerRow, utilsCluster);
});
