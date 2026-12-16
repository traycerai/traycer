import { expect, test, type Page } from "@playwright/test";

import { fixture, nextFrames } from "./support/fixtures.ts";

// A task-list row draws its task's labels as a bar on its leading edge: past
// three labels the bar keeps two colour pieces and a third place holding three
// dots. Which colours, in what order and how many pieces are in
// `side-tab-strip.test.tsx`; here, the claims only real layout answers, on the
// 32px row of the desktop task list: the pieces stay bar-shaped, the three
// places share the bar's height, and the dots fit the third place.

test.use({ viewport: { width: 900, height: 900 } });

const TASK_ID = "fixture-zeta";
const FIVE_COLORS = ["#81c995", "#c58af9", "#fcad70", "#8ab4f8", "#f28b82"];

interface Box {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

interface BarReading {
  readonly rowHeight: number;
  readonly pieces: ReadonlyArray<Box>;
  readonly more: Box | null;
  readonly dots: ReadonlyArray<Box>;
}

async function openRowWithFiveLabels(page: Page): Promise<void> {
  await page.goto(`${fixture("side-tab-strip")}?edge=left`);
  await page.waitForFunction("window.__sideTabStripProbe?.ready === true");
  await page.evaluate(`(async () => {
    const { seedTaskLabelColors } = await import("/src/__tests__/browser/organization-seed.ts");
    seedTaskLabelColors({ kind: "epic", id: "${TASK_ID}" }, ${JSON.stringify(FIVE_COLORS)});
  })()`);
  await expect(
    page
      .locator(`[data-task-list-row="${TASK_ID}"]`)
      .locator("[data-accent-more]"),
  ).toBeVisible();
  await page.mouse.move(1, 1);
  await nextFrames(page, 4);
}

const READ_BAR = `(() => {
  const row = document.querySelector('[data-task-list-row="${TASK_ID}"]');
  const bar = row?.querySelector('[data-testid="side-tab-accent"]');
  if (row === null || row === undefined || bar === null || bar === undefined)
    throw new Error("no bar on the row");
  const box = (node) => {
    const r = node.getBoundingClientRect();
    return { x: r.x, y: r.y, width: r.width, height: r.height };
  };
  const more = bar.querySelector("[data-accent-more]");
  return {
    rowHeight: box(row).height,
    pieces: [...bar.querySelectorAll("[data-accent-piece]")].map(box),
    more: more === null ? null : box(more),
    dots: more === null ? [] : [...more.children].map(box),
  };
})()`;

function readBar(page: Page): Promise<BarReading> {
  return page.evaluate<BarReading>(READ_BAR);
}

test("a five-label bar is on a 32px row with two colour pieces and the dots", async ({
  page,
}) => {
  await openRowWithFiveLabels(page);

  const bar = await readBar(page);

  expect(bar.rowHeight).toBe(32);
  expect(bar.pieces).toHaveLength(2);
  expect(bar.dots).toHaveLength(3);
});

test("each colour piece of a five-label bar is taller than it is wide", async ({
  page,
}) => {
  await openRowWithFiveLabels(page);

  const { pieces } = await readBar(page);

  for (const piece of pieces) {
    expect(piece.height).toBeGreaterThan(piece.width);
  }
});

test("the three places of a five-label bar are as tall as one another, within a pixel", async ({
  page,
}) => {
  await openRowWithFiveLabels(page);

  const { pieces, more } = await readBar(page);
  if (more === null) throw new Error("the bar has no third place");
  const heights = [...pieces.map((piece) => piece.height), more.height];

  expect(Math.max(...heights) - Math.min(...heights)).toBeLessThanOrEqual(1);
});

test("the dots of a five-label bar sit inside its third place", async ({
  page,
}) => {
  await openRowWithFiveLabels(page);

  const { more, dots } = await readBar(page);
  if (more === null) throw new Error("the bar has no third place");

  for (const dot of dots) {
    expect(dot.x).toBeGreaterThanOrEqual(more.x);
    expect(dot.y).toBeGreaterThanOrEqual(more.y);
    expect(dot.x + dot.width).toBeLessThanOrEqual(more.x + more.width);
    expect(dot.y + dot.height).toBeLessThanOrEqual(more.y + more.height);
  }
});
