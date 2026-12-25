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
  readonly frameSize?: { readonly width: number; readonly height: number };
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
    readonly drag: {
      readonly target: "link" | "image";
      readonly label: string | null;
      readonly src: string | null;
      readonly x: number;
      readonly y: number;
    } | null;
  };
  readonly fieldCaret: Region | null;
}

declare global {
  interface Window {
    __touchBarScene?: (scene: Scene | null) => void;
    __touchBarUpdate?: (scene: Scene | null) => void;
    __touchBarResizeHandles?: () => void;
    __touchBarCompactToolbar?: () => void;
    __touchBarReadOnlyToolbar?: () => void;
    __touchBarHandleBegins?: {
      readonly which: "start" | "end";
      readonly clientX: number;
      readonly clientY: number;
    }[];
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

test("Android's handles at left, right and bottom frame edges stay inside the tile and take pointer hits", async ({
  page,
}) => {
  await show(
    page,
    selectionScene(
      "android",
      { x: 0, y: 200, width: 2, height: 20 },
      { x: 518, y: 200, width: 2, height: 20 },
    ),
  );
  const layer = await placed(page, page.getByRole("toolbar"));

  for (const which of ["start", "end"] as const) {
    const handle = page.locator(`[data-selection-handle="${which}"]`);
    const drop = handle.locator("> div");
    const handleBox = await boxOf(handle);
    expectInside(handleBox, layer, `${which} handle`);
    expectInside(await boxOf(drop), layer, `${which} drop`);
    const cx = handleBox.x + handleBox.width / 2;
    const cy = handleBox.y + handleBox.height / 2;
    await page.mouse.move(cx, cy);
    await page.mouse.down();
    await page.mouse.up();
    const begins = await page.evaluate(
      () => window.__touchBarHandleBegins ?? [],
    );
    const last = begins.at(-1);
    expect(last?.which).toBe(which);
    expect(Math.abs((last?.clientX ?? -999) - cx)).toBeLessThanOrEqual(1);
    expect(Math.abs((last?.clientY ?? -999) - cy)).toBeLessThanOrEqual(1);
  }

  await show(
    page,
    selectionScene(
      "android",
      { x: 120, y: 780, width: 2, height: 20 },
      { x: 300, y: 780, width: 2, height: 20 },
    ),
  );
  const bottomLayer = await placed(page, page.getByRole("toolbar"));

  for (const which of ["start", "end"] as const) {
    const handle = page.locator(`[data-selection-handle="${which}"]`);
    const drop = handle.locator("> div");
    const handleBox = await boxOf(handle);
    expectInside(handleBox, bottomLayer, `bottom ${which} handle`);
    expectInside(await boxOf(drop), bottomLayer, `bottom ${which} drop`);
    const cx = handleBox.x + handleBox.width / 2;
    const cy = handleBox.y + handleBox.height / 2;
    await page.mouse.move(cx, cy);
    await page.mouse.down();
    await page.mouse.up();
    const begins = await page.evaluate(
      () => window.__touchBarHandleBegins ?? [],
    );
    const last = begins.at(-1);
    expect(last?.which).toBe(which);
    expect(Math.abs((last?.clientX ?? -999) - cx)).toBeLessThanOrEqual(1);
    expect(Math.abs((last?.clientY ?? -999) - cy)).toBeLessThanOrEqual(1);
  }
});

test("Android's short selections at right and left edges send each visible knob press to its own handle", async ({
  page,
}) => {
  for (const pair of [
    {
      name: "short right-edge",
      start: { x: 492, y: 200, width: 2, height: 20 },
      end: { x: 518, y: 200, width: 2, height: 20 },
    },
    {
      name: "short left-edge",
      start: { x: 0, y: 200, width: 2, height: 20 },
      end: { x: 10, y: 200, width: 2, height: 20 },
    },
  ] as const) {
    await show(page, selectionScene("android", pair.start, pair.end));
    const layer = await placed(page, page.getByRole("toolbar"));

    for (const which of ["start", "end"] as const) {
      const handle = page.locator(`[data-selection-handle="${which}"]`);
      const drop = handle.locator("> div");
      const handleBox = await boxOf(handle);
      const dropBox = await boxOf(drop);
      expectInside(handleBox, layer, `${pair.name} ${which} handle`);
      expectInside(dropBox, layer, `${pair.name} ${which} drop`);

      const cx = dropBox.x + dropBox.width / 2;
      const cy = dropBox.y + dropBox.height / 2;
      await page.mouse.move(cx, cy);
      await page.mouse.down();
      await page.mouse.up();
      const begins = await page.evaluate(
        () => window.__touchBarHandleBegins ?? [],
      );
      const last = begins.at(-1);
      expect(last?.which, `${pair.name} ${which} knob hit`).toBe(which);
      expect(Math.abs((last?.clientX ?? -999) - cx)).toBeLessThanOrEqual(1);
      expect(Math.abs((last?.clientY ?? -999) - cy)).toBeLessThanOrEqual(1);
    }
  }
});

test("Android omits offscreen endpoints during scroll while keeping an on-screen edge handle hittable", async ({
  page,
}) => {
  await show(
    page,
    selectionScene(
      "android",
      { x: 40, y: -100, width: 2, height: 20 },
      { x: 518, y: 200, width: 2, height: 20 },
    ),
  );
  const layer = await placed(page, page.getByRole("toolbar"));
  await expect(page.locator('[data-selection-handle="start"]')).toHaveCount(0);
  const endHandle = page.locator('[data-selection-handle="end"]');
  const endDrop = endHandle.locator("> div");
  const endDropBox = await boxOf(endDrop);
  expectInside(await boxOf(endHandle), layer, "on-screen right end handle");
  expectInside(endDropBox, layer, "on-screen right end drop");
  await page.mouse.move(
    endDropBox.x + endDropBox.width / 2,
    endDropBox.y + endDropBox.height / 2,
  );
  await page.mouse.down();
  await page.mouse.up();
  const endBegins = await page.evaluate(
    () => window.__touchBarHandleBegins ?? [],
  );
  expect(endBegins.at(-1)?.which).toBe("end");

  await show(
    page,
    selectionScene(
      "android",
      { x: 0, y: 200, width: 2, height: 20 },
      { x: 200, y: 900, width: 2, height: 20 },
    ),
  );
  const secondLayer = await placed(page, page.getByRole("toolbar"));
  await expect(page.locator('[data-selection-handle="end"]')).toHaveCount(0);
  const startHandle = page.locator('[data-selection-handle="start"]');
  const startDrop = startHandle.locator("> div");
  const startDropBox = await boxOf(startDrop);
  expectInside(
    await boxOf(startHandle),
    secondLayer,
    "on-screen left start handle",
  );
  expectInside(startDropBox, secondLayer, "on-screen left start drop");
  await page.mouse.move(
    startDropBox.x + startDropBox.width / 2,
    startDropBox.y + startDropBox.height / 2,
  );
  await page.mouse.down();
  await page.mouse.up();
  const startBegins = await page.evaluate(
    () => window.__touchBarHandleBegins ?? [],
  );
  expect(startBegins.at(-1)?.which).toBe("start");
});

test("Android separates reversed same-row carets at 1:1 so pressing each visible knob hits its own handle", async ({
  page,
}) => {
  await show(page, {
    ...selectionScene(
      "android",
      { x: 200, y: 200, width: 2, height: 20 },
      { x: 178, y: 200, width: 2, height: 20 },
    ),
    frameSize: { width: 390, height: 600 },
  });
  const layer = await placed(page, page.getByRole("toolbar"));
  const startDropBox = await boxOf(
    page.locator('[data-selection-handle="start"] > div'),
  );
  const endDropBox = await boxOf(
    page.locator('[data-selection-handle="end"] > div'),
  );
  expectInside(startDropBox, layer, "reversed start drop");
  expectInside(endDropBox, layer, "reversed end drop");
  expect(Math.abs(startDropBox.x - endDropBox.x)).toBeGreaterThanOrEqual(19.5);

  for (const which of ["start", "end"] as const) {
    const drop = page.locator(`[data-selection-handle="${which}"] > div`);
    const dropBox = await boxOf(drop);
    const cx = dropBox.x + dropBox.width / 2;
    const cy = dropBox.y + dropBox.height / 2;
    await page.mouse.move(cx, cy);
    await page.mouse.down();
    await page.mouse.up();
    const begins = await page.evaluate(
      () => window.__touchBarHandleBegins ?? [],
    );
    const last = begins.at(-1);
    expect(last?.which, `reversed ${which} knob hit`).toBe(which);
    expect(Math.abs((last?.clientX ?? -999) - cx)).toBeLessThanOrEqual(1);
    expect(Math.abs((last?.clientY ?? -999) - cy)).toBeLessThanOrEqual(1);
  }
});

for (const platform of ["android", "ios"] as const) {
  test(`${platform}'s bar for a tall, narrow selection at the left or right edge keeps every action inside the tile`, async ({
    page,
  }) => {
    for (const edge of [
      {
        name: "left",
        start: { x: 0, y: -2000, width: 2, height: 20 },
        end: { x: 20, y: 3980, width: 2, height: 20 },
      },
      {
        name: "right",
        start: { x: 500, y: -2000, width: 2, height: 20 },
        end: { x: 518, y: 3980, width: 2, height: 20 },
      },
    ] as const) {
      await show(page, selectionScene(platform, edge.start, edge.end));
      const bar = page.getByRole("toolbar");
      const layer = await placed(page, bar);
      expectInside(await boxOf(bar), layer, `${edge.name} bar`);
      const buttons = await bar.getByRole("button").all();
      expect(buttons.length).toBeGreaterThanOrEqual(2);
      for (const button of buttons) {
        expectInside(
          await boxOf(button),
          layer,
          `${edge.name} ${await button.innerText()}`,
        );
      }
    }
  });
}

test("iOS's menu for a tall, narrow link at the right or left edge keeps every row in the tile", async ({
  page,
}) => {
  for (const edge of [
    { name: "right", x: 500 },
    { name: "left", x: 0 },
  ] as const) {
    await show(page, {
      platform: "ios",
      gestures: {
        gesture: 1,
        menu: {
          target: "link",
          href: "https://example.com/edge",
          linkText: "Edge",
          src: null,
          rect: { x: edge.x, y: -100, width: 20, height: 1100 },
        },
        selection: null,
        drag: null,
      },
      fieldCaret: null,
    });
    const menu = page.getByRole("menu");
    const layer = await placed(page, menu);

    expectInside(await boxOf(menu), layer, `${edge.name} menu`);
    const rows = await page.getByRole("menuitem").all();
    expect(rows).toHaveLength(3);
    for (const row of rows) {
      expectInside(
        await boxOf(row),
        layer,
        `${edge.name} row ${await row.innerText()}`,
      );
    }
  }
});

const ANDROID_IDLE_SCENE: Scene = {
  platform: "android",
  gestures: {
    gesture: 0,
    menu: null,
    selection: null,
    drag: null,
  },
  fieldCaret: null,
};

const ANDROID_LINK_MENU_SCENE: Scene = {
  platform: "android",
  gestures: {
    gesture: 1,
    menu: {
      target: "link",
      href: "https://example.com/docs",
      linkText: "Docs",
      src: null,
      rect: { x: 100, y: 300, width: 80, height: 20 },
    },
    selection: null,
    drag: null,
  },
  fieldCaret: null,
};

async function updateScene(page: Page, scene: Scene): Promise<void> {
  await page.evaluate((next) => {
    window.__touchBarUpdate?.(next);
  }, scene);
}

test("Android's link dialog hides the row-0 focus ring on touch open until ArrowDown moves onto it", async ({
  page,
}) => {
  await show(page, ANDROID_IDLE_SCENE);
  await expect(page.locator('[data-touch-ui="android"]')).toBeAttached();

  await page.evaluate(() => {
    window.dispatchEvent(
      new PointerEvent("pointerdown", { bubbles: true, pointerType: "touch" }),
    );
  });
  await updateScene(page, ANDROID_LINK_MENU_SCENE);

  const menu = page.getByRole("menu");
  const firstItem = page.getByRole("menuitem").first();
  await expect(firstItem).toBeVisible();
  await expect(menu).toBeFocused();
  expect(await firstItem.evaluate((el) => el.matches(":focus-visible"))).toBe(
    false,
  );
  expect(await firstItem.evaluate((el) => getComputedStyle(el).boxShadow)).toBe(
    "none",
  );

  await page.keyboard.press("ArrowDown");
  await expect(firstItem).toBeFocused();
  expect(await firstItem.evaluate((el) => el.matches(":focus-visible"))).toBe(
    true,
  );
  await expect
    .poll(() => firstItem.evaluate((el) => getComputedStyle(el).boxShadow))
    .not.toBe("none");
});

test("Android's link dialog focuses row 0 with a visible focus ring when opened after keyboard input", async ({
  page,
}) => {
  await show(page, ANDROID_IDLE_SCENE);
  await expect(page.locator('[data-touch-ui="android"]')).toBeAttached();

  await page.keyboard.press("Tab");
  await updateScene(page, ANDROID_LINK_MENU_SCENE);

  const firstItem = page.getByRole("menuitem").first();
  await expect(firstItem).toBeVisible();
  await expect(firstItem).toBeFocused();
  expect(await firstItem.evaluate((el) => el.matches(":focus-visible"))).toBe(
    true,
  );
  await expect
    .poll(() => firstItem.evaluate((el) => getComputedStyle(el).boxShadow))
    .not.toBe("none");
});

test("Android's link dialog centres at 77% width and scrolls inside itself in short landscape", async ({
  page,
}) => {
  const settledBox = async (locator: Locator): Promise<Box> => {
    await expect(locator).toBeVisible();
    await nextFrames(page, 2);
    await locator.evaluate((el) =>
      Promise.all(el.getAnimations().map((animation) => animation.finished)),
    );
    return boxOf(locator);
  };

  await page.setViewportSize({ width: 390, height: 600 });
  await show(page, ANDROID_LINK_MENU_SCENE);

  const dialog = page.getByRole("dialog", { name: "Docs" });
  const portrait = await settledBox(dialog);

  expect(Math.abs(portrait.width - 390 * 0.77)).toBeLessThanOrEqual(1);
  expect(
    Math.abs(portrait.x + portrait.width / 2 - 390 / 2),
  ).toBeLessThanOrEqual(1);
  expect(
    Math.abs(portrait.y + portrait.height / 2 - 600 / 2),
  ).toBeLessThanOrEqual(1);

  await page.setViewportSize({ width: 667, height: 180 });
  const landscape = await settledBox(dialog);

  expectInside(
    landscape,
    { x: 0, y: 0, width: 667, height: 180 },
    "landscape dialog",
  );
  const overflow = await dialog.evaluate((el) => ({
    scrollHeight: el.scrollHeight,
    clientHeight: el.clientHeight,
  }));
  expect(overflow.scrollHeight).toBeGreaterThan(overflow.clientHeight);
});

test("iOS link menu and selection bar stay clear of a bottom safe-area inset while keeping an 8px edge floor", async ({
  page,
}) => {
  page.on("pageerror", (error) => {
    throw error;
  });
  await page.goto(fixture("browser-touch-bar-placement"));
  await page.waitForFunction(() => window.__touchBarScene !== undefined);
  await page.evaluate(() => {
    const { style } = document.documentElement;
    style.setProperty("--safe-area-inset-top", "0px");
    style.setProperty("--safe-area-inset-right", "0px");
    style.setProperty("--safe-area-inset-bottom", "34px");
    style.setProperty("--safe-area-inset-left", "0px");
    window.dispatchEvent(new Event("resize"));
  });

  const menuScene: Scene = {
    platform: "ios",
    gestures: {
      gesture: 1,
      menu: {
        target: "link",
        href: "https://example.com/edge",
        linkText: "Edge",
        src: null,
        rect: { x: 0, y: 0, width: 80, height: 590 },
      },
      selection: null,
      drag: null,
    },
    fieldCaret: null,
  };
  await page.evaluate((next) => {
    window.__touchBarScene?.(next);
  }, menuScene);

  const menu = page.getByRole("menu");
  const menuLayer = await placed(page, menu);
  const menuBox = await boxOf(menu);

  expect
    .soft(menuBox.y + menuBox.height, "link menu bottom")
    .toBeLessThanOrEqual(menuLayer.y + menuLayer.height - 34 + 0.5);
  expect
    .soft(menuBox.x, "link menu left")
    .toBeGreaterThanOrEqual(menuLayer.x + 8 - 0.5);

  await page.evaluate(
    (next) => {
      window.__touchBarScene?.(next);
    },
    selectionScene(
      "ios",
      { x: 0, y: 0, width: 2, height: 20 },
      { x: 80, y: 690, width: 2, height: 20 },
    ),
  );

  const bar = page.getByRole("toolbar");
  const barLayer = await placed(page, bar);
  const barBox = await boxOf(bar);

  expect
    .soft(barBox.y + barBox.height, "selection bar bottom")
    .toBeLessThanOrEqual(barLayer.y + barLayer.height - 34 + 0.5);
  expect
    .soft(barBox.x, "selection bar left")
    .toBeGreaterThanOrEqual(barLayer.x + 8 - 0.5);
});

test("iOS selection bar clears start knob above and end knob below", async ({
  page,
}) => {
  await show(
    page,
    selectionScene(
      "ios",
      { x: 180, y: 280, width: 2, height: 20 },
      { x: 280, y: 280, width: 2, height: 20 },
    ),
  );
  const aboveBar = page.getByRole("toolbar");
  const aboveLayer = await placed(page, aboveBar);
  const aboveBarBox = await boxOf(aboveBar);
  const startKnobBox = await boxOf(
    page.locator('[data-selection-handle="start"] > div > div'),
  );

  expectInside(aboveBarBox, aboveLayer, "iOS bar above");
  expect(aboveBarBox.y + aboveBarBox.height).toBeLessThanOrEqual(
    startKnobBox.y - 4,
  );

  await show(
    page,
    selectionScene(
      "ios",
      { x: 180, y: 10, width: 2, height: 20 },
      { x: 280, y: 10, width: 2, height: 20 },
    ),
  );
  const belowBar = page.getByRole("toolbar");
  const belowLayer = await placed(page, belowBar);
  const belowBarBox = await boxOf(belowBar);
  const endKnobBox = await boxOf(
    page.locator('[data-selection-handle="end"] > div > div'),
  );

  expectInside(belowBarBox, belowLayer, "iOS bar below");
  expect(belowBarBox.y).toBeGreaterThanOrEqual(
    endKnobBox.y + endKnobBox.height + 4,
  );
});

test("Android Select all on a long page with visible start handle places the bar below the start handle's teardrop", async ({
  page,
}) => {
  await show(
    page,
    selectionScene(
      "android",
      { x: 20, y: 10, width: 2, height: 20 },
      { x: 510, y: 3980, width: 2, height: 20 },
    ),
  );
  const bar = page.getByRole("toolbar");
  const layer = await placed(page, bar);
  const barBox = await boxOf(bar);
  const startDropBox = await boxOf(
    page.locator('[data-selection-handle="start"] > div'),
  );

  expectInside(barBox, layer, "bar");
  expect(barBox.y).toBeGreaterThanOrEqual(startDropBox.y + startDropBox.height);
});

test("iOS very short selection at the top edge splits overlapping handle hit areas so pressing the visible start area hits start", async ({
  page,
}) => {
  await show(
    page,
    selectionScene(
      "ios",
      { x: 200, y: 0, width: 2, height: 20 },
      { x: 210, y: 0, width: 2, height: 20 },
    ),
  );
  await placed(page, page.getByRole("toolbar"));

  const startStemBox = await boxOf(
    page.locator('[data-selection-handle="start"] > div'),
  );
  const endStemBox = await boxOf(
    page.locator('[data-selection-handle="end"] > div'),
  );

  await page.mouse.move(
    startStemBox.x + startStemBox.width / 2,
    startStemBox.y + startStemBox.height / 2,
  );
  await page.mouse.down();
  await page.mouse.up();
  const startBegins = await page.evaluate(
    () => window.__touchBarHandleBegins ?? [],
  );
  expect(startBegins.at(-1)?.which).toBe("start");

  await page.mouse.move(
    endStemBox.x + endStemBox.width / 2,
    endStemBox.y + endStemBox.height / 2,
  );
  await page.mouse.down();
  await page.mouse.up();
  const endBegins = await page.evaluate(
    () => window.__touchBarHandleBegins ?? [],
  );
  expect(endBegins.at(-1)?.which).toBe("end");
});

test("iOS short mid-page selection keeps full dot hit reach on both handles", async ({
  page,
}) => {
  // At 0.75 scale, 12 frame px = 9 CSS px between carets.
  await show(
    page,
    selectionScene(
      "ios",
      { x: 200, y: 280, width: 2, height: 20 },
      { x: 212, y: 280, width: 2, height: 20 },
    ),
  );
  await placed(page, page.getByRole("toolbar"));

  const startKnobBox = await boxOf(
    page.locator('[data-selection-handle="start"] > div > div'),
  );
  const endKnobBox = await boxOf(
    page.locator('[data-selection-handle="end"] > div > div'),
  );

  await page.mouse.move(
    startKnobBox.x + startKnobBox.width / 2 + 6,
    startKnobBox.y + startKnobBox.height / 2,
  );
  await page.mouse.down();
  await page.mouse.up();
  const startBegins = await page.evaluate(
    () => window.__touchBarHandleBegins ?? [],
  );
  expect(startBegins.at(-1)?.which).toBe("start");

  await page.mouse.move(
    endKnobBox.x + endKnobBox.width / 2 - 6,
    endKnobBox.y + endKnobBox.height / 2,
  );
  await page.mouse.down();
  await page.mouse.up();
  const endBegins = await page.evaluate(
    () => window.__touchBarHandleBegins ?? [],
  );
  expect(endBegins.at(-1)?.which).toBe("end");
});

function hasCoarsePointer(page: Page): Promise<boolean> {
  return page.evaluate(() => matchMedia("(pointer: coarse)").matches);
}

/** Draws a piece of the tile's chrome, which no scene includes. */
async function showChrome(
  page: Page,
  piece:
    | "__touchBarResizeHandles"
    | "__touchBarCompactToolbar"
    | "__touchBarReadOnlyToolbar",
): Promise<void> {
  page.on("pageerror", (error) => {
    throw error;
  });
  await page.goto(fixture("browser-touch-bar-placement"));
  await page.waitForFunction((name) => window[name] !== undefined, piece);
  await page.evaluate((name) => {
    window[name]?.();
  }, piece);
}

/**
 * `surface` itself, and everything in it that takes the pointer, keeps the
 * phone from selecting text under a resting finger.
 */
async function expectUnselectable(
  surface: Locator,
  what: string,
): Promise<void> {
  await expect(surface, what).toHaveCount(1);
  const selectable = await surface.evaluate((root) =>
    [root, ...root.querySelectorAll("*")]
      .filter(
        (element) =>
          element === root ||
          getComputedStyle(element).pointerEvents !== "none",
      )
      .filter((element) => getComputedStyle(element).userSelect !== "none")
      .map((element) => element.outerHTML.slice(0, 120)),
  );
  expect.soft(selectable, `${what}: selectable elements`).toEqual([]);
}

test.describe("on a touch screen, nothing a finger can rest on selects text", () => {
  test.use({ isMobile: true, hasTouch: true });

  for (const platform of ["android", "ios"] as const) {
    test(`${platform}'s selection handles and bar`, async ({ page }) => {
      const start = { x: 100, y: 400, width: 2, height: 20 };
      const end = { ...start, x: 300 };
      const scene = selectionScene(platform, start, end);
      await show(page, {
        ...scene,
        gestures: {
          ...scene.gestures,
          selection: { start, end, editable: true },
        },
      });
      expect(await hasCoarsePointer(page)).toBe(true);
      const bar = page.getByRole("toolbar");
      // The bar waits for the layer's size, as the handles' placement does.
      await placed(page, bar);

      for (const which of ["start", "end"] as const) {
        await expectUnselectable(
          page.locator(`[data-selection-handle="${which}"]`),
          `${which} handle`,
        );
      }
      // iOS rules its four actions apart; the dividers take the pointer too.
      await expect(bar.locator(":scope > span")).toHaveCount(
        platform === "ios" ? 3 : 0,
      );
      await expectUnselectable(bar, "selection bar");
    });

    test(`${platform}'s drag shadow chip`, async ({ page }) => {
      await show(page, {
        platform,
        gestures: {
          gesture: 1,
          menu: null,
          selection: null,
          drag: {
            target: "link",
            label: "A dragged story",
            src: null,
            x: 260,
            y: 400,
          },
        },
        fieldCaret: null,
      });
      expect(await hasCoarsePointer(page)).toBe(true);
      const chip = page.locator("[data-drag-shadow] > div");
      await expect(chip).toHaveText("A dragged story");

      await expectUnselectable(chip, "drag shadow chip");
    });
  }

  test("android's link dialog and its scrim", async ({ page }) => {
    await show(page, ANDROID_LINK_MENU_SCENE);
    expect(await hasCoarsePointer(page)).toBe(true);
    const dialog = page.getByRole("dialog", { name: "Docs" });
    await expect(dialog.getByText("Docs", { exact: true })).toBeVisible();
    await expect(dialog.getByText("https://example.com/docs")).toBeVisible();
    await expect(dialog.getByRole("menuitem")).toHaveCount(3);

    await expectUnselectable(dialog, "link dialog");
    await expectUnselectable(
      page.locator('[data-slot="dialog-overlay"]'),
      "scrim",
    );
  });

  test("ios's link menu", async ({ page }) => {
    await show(page, {
      ...ANDROID_LINK_MENU_SCENE,
      platform: "ios",
    });
    expect(await hasCoarsePointer(page)).toBe(true);
    const menu = page.getByRole("menu");
    await expect(menu.getByRole("menuitem")).toHaveCount(3);

    await expectUnselectable(menu, "link menu");
  });

  test("the viewport's resize handles", async ({ page }) => {
    await showChrome(page, "__touchBarResizeHandles");
    expect(await hasCoarsePointer(page)).toBe(true);

    for (const { role, name } of [
      { role: "separator", name: "Resize viewport width from left" },
      { role: "separator", name: "Resize viewport width" },
      { role: "separator", name: "Resize viewport height" },
      { role: "button", name: "Resize viewport from bottom left" },
      { role: "button", name: "Resize viewport from bottom right" },
    ] as const) {
      const handle = page.getByRole(role, { name, exact: true });
      await expect(handle).toBeVisible();
      await expectUnselectable(handle, name);
    }
  });

  test("the compact toolbar, with its address field left selectable", async ({
    page,
  }) => {
    await showChrome(page, "__touchBarCompactToolbar");
    expect(await hasCoarsePointer(page)).toBe(true);
    const toolbar = page.getByTestId("browser-tile-toolbar-compact");

    await expect(toolbar).toHaveCSS("user-select", "none");
    await expect(
      toolbar.getByRole("textbox", { name: "Browser address" }),
    ).not.toHaveCSS("user-select", "none");
  });

  test("the compact toolbar, with its read-only address left selectable", async ({
    page,
  }) => {
    await showChrome(page, "__touchBarReadOnlyToolbar");
    expect(await hasCoarsePointer(page)).toBe(true);
    const toolbar = page.getByTestId("browser-tile-toolbar-compact");

    await expect(toolbar).toHaveCSS("user-select", "none");
    await expect(
      toolbar.getByText("https://example.com/", { exact: true }),
    ).not.toHaveCSS("user-select", "none");
  });
});

test("with a mouse a selection handle is left selectable: the rule is for touch", async ({
  page,
}) => {
  await show(
    page,
    selectionScene(
      "ios",
      { x: 100, y: 400, width: 2, height: 20 },
      { x: 300, y: 400, width: 2, height: 20 },
    ),
  );
  expect(await hasCoarsePointer(page)).toBe(false);
  await placed(page, page.getByRole("toolbar"));

  await expect(page.locator('[data-selection-handle="start"]')).not.toHaveCSS(
    "user-select",
    "none",
  );
});
