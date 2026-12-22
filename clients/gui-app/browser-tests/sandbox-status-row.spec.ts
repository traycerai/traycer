import { expect, test, type Locator, type Page } from "@playwright/test";

import { fixture, nextFrames } from "./support/fixtures.ts";

// Open, Suspend and Destroy follow the row's own width: beside the body once
// the card is at least 28rem, and on one line under the details below that. Where a box sits
// is what jsdom cannot decide, and so is each tile's share of its row in the
// chat's sandbox card. The fixture is the real row and the real tile list
// (`sandbox-status-row.html`).

test.use({
  viewport: { width: 1280, height: 800 },
  deviceScaleFactor: 1,
});

interface Box {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

const NARROW_CARD_IDS = [
  "creating",
  "awake",
  "suspended",
  "frozen",
  "stopping",
  "stopped",
  "unavailable",
  "unknown",
  "destroyed",
  "failed",
] as const;

async function openFixture(page: Page): Promise<void> {
  await page.goto(fixture("sandbox-status-row"));
  await expect(page.getByTestId("fixture-card-awake")).toHaveCount(2);
  await expect(page.getByTestId("fixture-card-frozen")).toHaveCount(2);
  await nextFrames(page, 2);
}

async function box(locator: Locator, what: string): Promise<Box> {
  const result = await locator.boundingBox();
  if (result === null) throw new Error(`${what} has no layout box`);
  return result;
}

function rightOf(item: Box): number {
  return item.x + item.width;
}

function bottomOf(item: Box): number {
  return item.y + item.height;
}

function centreY(item: Box): number {
  return item.y + item.height / 2;
}

/** Vertical centre of the block the boxes cover together. */
function unionCentreY(...boxes: readonly Box[]): number {
  const top = Math.min(...boxes.map((item) => item.y));
  const bottom = Math.max(...boxes.map(bottomOf));
  return (top + bottom) / 2;
}

/** Open, Suspend and Destroy on one line, in that order. */
function expectOneLine(open: Box, suspend: Box, destroy: Box): void {
  expect(Math.abs(centreY(open) - centreY(suspend))).toBeLessThanOrEqual(1);
  expect(Math.abs(centreY(suspend) - centreY(destroy))).toBeLessThanOrEqual(1);
  expect(rightOf(open)).toBeLessThanOrEqual(suspend.x);
  expect(rightOf(suspend)).toBeLessThanOrEqual(destroy.x);
}

function expectInside(inner: Box, outer: Box): void {
  expect(inner.x).toBeGreaterThanOrEqual(outer.x);
  expect(inner.y).toBeGreaterThanOrEqual(outer.y);
  expect(rightOf(inner)).toBeLessThanOrEqual(rightOf(outer));
  expect(bottomOf(inner)).toBeLessThanOrEqual(bottomOf(outer));
}

function awakeCard(page: Page, width: "22rem" | "44rem"): Locator {
  return page
    .getByTestId(`fixture-cards-${width}`)
    .getByTestId("fixture-card-awake");
}

/** The OS tile, the name-and-details body, and the three actions. */
function rowParts(card: Locator): {
  readonly icon: Locator;
  readonly body: Locator;
  readonly details: Locator;
  readonly open: Locator;
  readonly suspend: Locator;
  readonly destroy: Locator;
} {
  const layout = card.locator(":scope > div > div");
  return {
    icon: layout.locator(":scope > span"),
    body: layout.locator(":scope > div").first(),
    details: card.getByTestId("sandbox-status-row-details"),
    open: card.getByTestId("sandbox-status-row-open"),
    suspend: card.getByTestId("sandbox-status-row-suspend"),
    destroy: card.getByTestId("sandbox-status-row-destroy"),
  };
}

/**
 * Right edge of the card's padded content: the grid's border box minus its
 * own right padding, which is where a right-aligned action ends.
 */
async function contentRight(card: Locator): Promise<number> {
  const edge = await card.evaluate((element) => {
    const row = element.firstElementChild;
    const grid = row === null ? null : row.firstElementChild;
    if (!(grid instanceof HTMLElement)) return null;
    const padding = Number.parseFloat(getComputedStyle(grid).paddingRight);
    if (Number.isNaN(padding)) return null;
    return grid.getBoundingClientRect().right - padding;
  });
  if (edge === null) {
    throw new Error("the card has no grid to read a content edge from");
  }
  return edge;
}

test("in a wide card Open, Suspend and Destroy sit to the right of the body, on one line, centred with the icon and body", async ({
  page,
}) => {
  await openFixture(page);
  const card = awakeCard(page, "44rem");
  const parts = rowParts(card);
  await expect(parts.open).toBeVisible();
  await expect(parts.suspend).toBeVisible();
  await expect(parts.destroy).toBeVisible();

  const cardBox = await box(card, "the wide awake card");
  const icon = await box(parts.icon, "the wide card's icon");
  const body = await box(parts.body, "the wide card's body");
  const open = await box(parts.open, "Open on the wide card");
  const suspend = await box(parts.suspend, "Suspend on the wide card");
  const destroy = await box(parts.destroy, "Destroy on the wide card");

  expect(open.x).toBeGreaterThanOrEqual(rightOf(body));
  for (const action of [open, suspend, destroy]) {
    expectInside(action, cardBox);
  }
  expectOneLine(open, suspend, destroy);
  // A couple of pixels of the icon-and-body block's vertical centre.
  expect(
    Math.abs(unionCentreY(open, suspend, destroy) - unionCentreY(icon, body)),
  ).toBeLessThanOrEqual(2);
});

test("in a narrow card Open, Suspend and Destroy sit on one line below the details, right-aligned to the card's content edge", async ({
  page,
}) => {
  await openFixture(page);
  const card = awakeCard(page, "22rem");
  const parts = rowParts(card);
  await expect(parts.open).toBeVisible();
  await expect(parts.suspend).toBeVisible();
  await expect(parts.destroy).toBeVisible();

  const cardBox = await box(card, "the narrow awake card");
  const details = await box(parts.details, "the narrow card's details");
  const open = await box(parts.open, "Open on the narrow card");
  const suspend = await box(parts.suspend, "Suspend on the narrow card");
  const destroy = await box(parts.destroy, "Destroy on the narrow card");
  const edge = await contentRight(card);

  expect(open.y).toBeGreaterThanOrEqual(bottomOf(details));
  expectOneLine(open, suspend, destroy);
  expect(Math.abs(rightOf(destroy) - edge)).toBeLessThanOrEqual(1);
  for (const action of [open, suspend, destroy]) {
    expectInside(action, cardBox);
  }
});

test("at the narrow width no card overflows sideways, and a long name wraps", async ({
  page,
}) => {
  await openFixture(page);
  const narrow = page.getByTestId("fixture-cards-22rem");
  await expect(narrow.locator("[data-testid^='fixture-card-']")).toHaveCount(
    NARROW_CARD_IDS.length,
  );

  for (const id of NARROW_CARD_IDS) {
    const card = narrow.getByTestId(`fixture-card-${id}`);
    const fit = await card.evaluate((element) => ({
      scrollWidth: element.scrollWidth,
      clientWidth: element.clientWidth,
    }));
    expect(fit.scrollWidth, id).toBe(fit.clientWidth);
  }

  const awakeName = await box(
    narrow
      .getByTestId("fixture-card-awake")
      .getByTestId("sandbox-status-row-name"),
    "the awake card's name",
  );
  const frozenName = await box(
    narrow
      .getByTestId("fixture-card-frozen")
      .getByTestId("sandbox-status-row-name"),
    "the frozen card's name",
  );
  expect(frozenName.height).toBeGreaterThan(awakeName.height);
});

for (const { width, across } of [
  { width: "44rem", across: 3 },
  { width: "22rem", across: 2 },
] as const) {
  test(`at ${width} up to ${String(across)} tiles share a row, and every row is full`, async ({
    page,
  }) => {
    await openFixture(page);
    const lists = page.getByTestId(`fixture-tiles-${width}`);
    for (const count of [1, 2, 3, 4, 5, 6]) {
      const list = lists.getByTestId(`fixture-tiles-of-${String(count)}`);
      const outer = await box(list, `the list of ${String(count)}`);
      const tiles = await list
        .getByTestId("sandbox-tile")
        .evaluateAll((elements) =>
          elements.map((element) => {
            const { top, left, right, height } =
              element.getBoundingClientRect();
            const name = element.querySelector<HTMLElement>(
              '[data-testid="sandbox-status-row-name"]',
            );
            return {
              top,
              left,
              right,
              height,
              overflow: element.scrollWidth - element.clientWidth,
              nameWidth: name?.offsetWidth ?? 0,
            };
          }),
        );
      const rows = Map.groupBy(tiles, (tile) => Math.round(tile.top));
      const full = Math.floor(count / across);
      const rest = count % across;
      expect([...rows.values()].map((row) => row.length)).toEqual([
        ...Array.from({ length: full }, () => across),
        ...(rest === 0 ? [] : [rest]),
      ]);
      for (const row of rows.values()) {
        const widths = row.map((tile) => tile.right - tile.left);
        expect(Math.max(...widths) - Math.min(...widths)).toBeLessThanOrEqual(
          1,
        );
        expect(Math.abs(row[0].left - outer.x)).toBeLessThanOrEqual(1);
        expect(
          Math.abs(row[row.length - 1].right - rightOf(outer)),
        ).toBeLessThanOrEqual(1);
        const heights = row.map((tile) => tile.height);
        expect(Math.max(...heights) - Math.min(...heights)).toBeLessThanOrEqual(
          1,
        );
      }
      for (const tile of tiles) {
        expect(tile.overflow).toBeLessThanOrEqual(0);
        expect(tile.nameWidth).toBeGreaterThan(90);
      }
    }
  });
}

for (const presses of [["Add 3"], ["Add 1", "Add 1", "Add 1"]] as const) {
  test(`a tile that starts a row is on it from its first frame (${presses.join(", ")})`, async ({
    page,
  }) => {
    await openFixture(page);
    const growing = page.getByTestId("fixture-growing");
    // Pressed and read inside one task a frame, while the tiles still open.
    const rows = await growing.evaluate(async (section, labels) => {
      const buttons = [...section.querySelectorAll("button")];
      for (const label of labels) {
        buttons.find((button) => button.textContent === label)?.click();
        await new Promise(requestAnimationFrame);
      }
      const tiles = [
        ...section.querySelectorAll('[data-testid="sandbox-tile"]'),
      ];
      const tops = tiles.map((tile) =>
        Math.round(tile.getBoundingClientRect().top),
      );
      return {
        opening: section
          .getAnimations({ subtree: true })
          .some(
            ({ effect, playState }) =>
              playState === "running" &&
              effect instanceof KeyframeEffect &&
              effect.target instanceof HTMLLIElement,
          ),
        perRow: [...Map.groupBy(tops, (top) => top).values()].map(
          (row) => row.length,
        ),
      };
    }, presses);
    expect(rows).toEqual({ opening: true, perRow: [3, 1] });
  });
}
