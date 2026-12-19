import { expect, test, type Locator, type Page } from "@playwright/test";
import { boxOf, fixture, nextFrames, type Box } from "./support/fixtures.ts";

/**
 * A phone's selection bar and link menu over a remote page, in a 390 by 600
 * tile showing a 520 by 800 frame (a scale of 0.75): whatever the page's
 * coordinates, what floats stays inside the tile.
 */

interface Region {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

interface Scene {
  readonly platform: "android" | "ios";
  readonly gestures: {
    readonly gesture: number;
    readonly menu: {
      readonly target: "link" | "image" | "text" | "editable";
      readonly href: string | null;
      readonly linkText: string | null;
      readonly src: string | null;
      readonly rect: Region;
    } | null;
    readonly selection: {
      readonly start: Region;
      readonly end: Region;
      readonly editable: boolean;
    } | null;
    readonly drag: null;
  };
  readonly fieldCaret: Region | null;
}

declare global {
  interface Window {
    __touchBarScene?: (scene: Scene | null) => void;
  }
}

const SCALE = 0.75;

function selectionScene(
  platform: Scene["platform"],
  start: Region,
  end: Region,
): Scene {
  return {
    platform,
    gestures: {
      gesture: 1,
      menu: null,
      selection: { start, end, editable: false },
      drag: null,
    },
    fieldCaret: null,
  };
}

async function show(page: Page, scene: Scene): Promise<void> {
  page.on("pageerror", (error) => {
    throw error;
  });
  await page.goto(fixture("browser-touch-bar-placement"));
  await page.waitForFunction(() => window.__touchBarScene !== undefined);
  await page.evaluate((next) => {
    window.__touchBarScene?.(next);
  }, scene);
}

/** The layer's box, once what floats in it has been placed and painted. */
async function placed(page: Page, floating: Locator): Promise<Box> {
  await expect(floating).toBeVisible();
  await nextFrames(page, 3);
  return boxOf(page.locator("[data-touch-ui]"));
}

function expectInside(inner: Box, outer: Box, what: string): void {
  expect.soft(inner.x, `${what} left`).toBeGreaterThanOrEqual(outer.x - 0.5);
  expect.soft(inner.y, `${what} top`).toBeGreaterThanOrEqual(outer.y - 0.5);
  expect
    .soft(inner.x + inner.width, `${what} right`)
    .toBeLessThanOrEqual(outer.x + outer.width + 0.5);
  expect
    .soft(inner.y + inner.height, `${what} bottom`)
    .toBeLessThanOrEqual(outer.y + outer.height + 0.5);
}

/** Select all on a page far taller than the tile. */
const SELECT_ALL = {
  start: { x: 0, y: -2000, width: 2, height: 20 },
  end: { x: 510, y: 3980, width: 2, height: 20 },
} as const;

test("Android's bar for Select all on a long page sits inside the selection at its top", async ({
  page,
}) => {
  await show(page, selectionScene("android", SELECT_ALL.start, SELECT_ALL.end));
  const bar = page.getByRole("toolbar");
  const layer = await placed(page, bar);
  const box = await boxOf(bar);

  expectInside(box, layer, "bar");
  expect(box.y - layer.y).toBeLessThanOrEqual(24);
});

test("iOS's bar for Select all on a long page is centred in the tile", async ({
  page,
}) => {
  await show(page, selectionScene("ios", SELECT_ALL.start, SELECT_ALL.end));
  const bar = page.getByRole("toolbar");
  const layer = await placed(page, bar);
  const box = await boxOf(bar);

  expectInside(box, layer, "bar");
  expect(
    Math.abs(box.y + box.height / 2 - (layer.y + layer.height / 2)),
  ).toBeLessThanOrEqual(2);
});

for (const platform of ["android", "ios"] as const) {
  test(`${platform}'s bar for a word at the left margin stays in the tile`, async ({
    page,
  }) => {
    await show(
      page,
      selectionScene(
        platform,
        { x: 0, y: 400, width: 2, height: 20 },
        { x: 40, y: 400, width: 2, height: 20 },
      ),
    );
    const bar = page.getByRole("toolbar");
    const layer = await placed(page, bar);

    expectInside(await boxOf(bar), layer, "bar");
  });

  test(`${platform}'s bar for a selection at the top of the page sits below it`, async ({
    page,
  }) => {
    const top = { x: 200, y: 10, width: 2, height: 20 };
    await show(page, selectionScene(platform, top, { ...top, x: 260 }));
    const bar = page.getByRole("toolbar");
    const layer = await placed(page, bar);
    const box = await boxOf(bar);

    expectInside(box, layer, "bar");
    expect(box.y).toBeGreaterThanOrEqual(
      layer.y + (top.y + top.height) * SCALE,
    );
  });

  test(`${platform}'s Paste in a field sits by its caret, not the field`, async ({
    page,
  }) => {
    const caret = { x: 100, y: 380, width: 2, height: 20 };
    await show(page, {
      platform,
      gestures: {
        gesture: 1,
        menu: {
          target: "editable",
          href: null,
          linkText: null,
          src: null,
          rect: { x: 20, y: 200, width: 480, height: 400 },
        },
        selection: null,
        drag: null,
      },
      fieldCaret: caret,
    });
    const bar = page.getByRole("toolbar");
    const layer = await placed(page, bar);
    const box = await boxOf(bar);
    const caretTop = layer.y + caret.y * SCALE;
    const caretBottom = layer.y + (caret.y + caret.height) * SCALE;

    expectInside(box, layer, "bar");
    const gap = Math.max(caretTop - (box.y + box.height), box.y - caretBottom);
    expect(gap).toBeGreaterThanOrEqual(0);
    expect(gap).toBeLessThanOrEqual(16);
  });
}

test("Android's bar below a selection at the top clears the teardrop handles", async ({
  page,
}) => {
  const top = { x: 200, y: 10, width: 2, height: 20 };
  await show(page, selectionScene("android", top, { ...top, x: 260 }));
  const bar = page.getByRole("toolbar");
  await placed(page, bar);
  const teardrops = page.locator("[data-selection-handle] > div");
  const bottoms = await Promise.all(
    (await teardrops.all()).map(async (drop) => {
      const box = await boxOf(drop);
      return box.y + box.height;
    }),
  );

  expect(bottoms).toHaveLength(2);
  expect((await boxOf(bar)).y).toBeGreaterThanOrEqual(Math.max(...bottoms));
});

test("iOS's menu for a link card taller than the tile keeps every row in the tile", async ({
  page,
}) => {
  await show(page, {
    platform: "ios",
    gestures: {
      gesture: 1,
      menu: {
        target: "link",
        href: "https://example.com/story",
        linkText: "A story",
        src: null,
        rect: { x: 10, y: -100, width: 500, height: 1100 },
      },
      selection: null,
      drag: null,
    },
    fieldCaret: null,
  });
  const menu = page.getByRole("menu");
  const layer = await placed(page, menu);

  expectInside(await boxOf(menu), layer, "menu");
  const rows = await page.getByRole("menuitem").all();
  expect(rows).toHaveLength(3);
  for (const row of rows) {
    expectInside(await boxOf(row), layer, `row ${await row.innerText()}`);
  }
});
