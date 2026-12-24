import {
  expect,
  test,
  type FrameLocator,
  type Locator,
  type Page,
} from "@playwright/test";

import {
  boxOf,
  centreOf,
  fixture,
  nextFrames,
  type Point,
} from "./support/fixtures.ts";

// Browser regression: a click, with Shift held or not, selects an element of a
// board in the real canvas, and a mark drawn over the board takes the click
// only on its ink.
//
// A fixture that sets the selection store directly skips the code a click
// depends on, so this one mounts the production canvas and clicks with trusted
// input: the XYFlow wrapper (its Shift selection key), the board's edit overlay,
// and the hit test in a real sandbox frame. Store rules stay in Vitest
// (`components/canvas-artifact/__tests__/`).

test.use({ viewport: { width: 1400, height: 900 }, actionTimeout: 10_000 });

const BOARD_TITLE = "Home";

interface SelectionProbe {
  readonly ready: boolean;
  readonly selectedTid: () => string | null;
  readonly serve: (url: string) => Promise<{
    readonly status: number;
    readonly mediaType: string;
    readonly base64: string;
  }>;
}

interface ProbeWindow extends Window {
  __selectionProbe?: SelectionProbe;
}

function board(page: Page): FrameLocator {
  return page.frameLocator(`iframe[title="${BOARD_TITLE}"]`);
}

/** Boards come from an address no network answers; the page serves them. */
async function serveBoardsFromPage(page: Page): Promise<void> {
  await page.route(
    /^https:\/\/artifact-[^/]+\.traycer-artifact\.invalid\//,
    async (route) => {
      const served = await page.evaluate(
        (url) => (window as ProbeWindow).__selectionProbe?.serve(url),
        route.request().url(),
      );
      if (served === undefined) {
        await route.abort();
        return;
      }
      await route.fulfill({
        status: served.status,
        contentType: served.mediaType,
        body: Buffer.from(served.base64, "base64"),
      });
    },
  );
}

async function open(page: Page): Promise<void> {
  await serveBoardsFromPage(page);
  await page.goto(fixture("canvas-selection"));
  await page.waitForFunction(
    () => (window as ProbeWindow).__selectionProbe?.ready === true,
  );
  // The positive event: the board's page is drawn.
  await expect(board(page).locator('[data-tid="first"]')).toBeVisible();
}

/**
 * A point of the board's own page, on the screen. The canvas draws the board
 * scaled, and a child frame's box is reported unscaled, so the point is mapped
 * through the frame's outer box and CSS size. The board sits at the canvas's
 * origin, so these are canvas coordinates too.
 */
async function onScreen(page: Page, inBoard: Point): Promise<Point> {
  const frame = page.locator(`iframe[title="${BOARD_TITLE}"]`);
  const outer = await boxOf(frame);
  const cssSize = await frame.evaluate((element) => ({
    width: element.clientWidth,
    height: element.clientHeight,
  }));
  return {
    x: outer.x + (inBoard.x * outer.width) / cssSize.width,
    y: outer.y + (inBoard.y * outer.height) / cssSize.height,
  };
}

async function centreOfElement(page: Page, tid: string): Promise<Point> {
  const centre = await board(page)
    .locator(`[data-tid="${tid}"]`)
    .evaluate((element) => {
      const rect = element.getBoundingClientRect();
      return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 };
    });
  return onScreen(page, centre);
}

async function click(page: Page, tid: string): Promise<void> {
  const point = await centreOfElement(page, tid);
  await page.mouse.click(point.x, point.y);
}

/**
 * A trusted Shift-click. XYFlow arms its selection key on the keydown, and a
 * click that lands before it has re-rendered passes for the wrong reason, so
 * the click waits for the pane to report the selection mode.
 */
async function shiftClick(page: Page, tid: string): Promise<void> {
  const point = await centreOfElement(page, tid);
  await page.keyboard.down("Shift");
  try {
    await expect(page.locator(".react-flow__pane.selection")).toBeAttached();
    await nextFrames(page, 2);
    await page.mouse.click(point.x, point.y);
  } finally {
    await page.keyboard.up("Shift");
  }
}

/** No panel describes the selection, so it is read from the store through the
 * fixture's probe. */
function selectedTid(page: Page): Promise<string | null> {
  return page.evaluate(
    () => (window as ProbeWindow).__selectionProbe?.selectedTid() ?? null,
  );
}

/** Picks `first`; the frame may still be starting, so the click is retried. */
async function selectFirst(page: Page): Promise<void> {
  await expect(async () => {
    await click(page, "first");
    await expect.poll(() => selectedTid(page), { timeout: 1000 }).toBe("first");
  }).toPass();
}

test("a burst of hover events settles on the final element", async ({
  page,
}) => {
  await open(page);
  const first = await centreOfElement(page, "first");
  const last = await centreOfElement(page, "second");
  const shield = page.locator(
    "[data-canvas-selection-overlay] > [role=presentation]",
  );
  await shield.evaluate(
    (node, points) => {
      for (const point of points)
        node.dispatchEvent(
          new PointerEvent("pointermove", {
            bubbles: true,
            clientX: point.x,
            clientY: point.y,
          }),
        );
    },
    [first, last],
  );
  const outline = page.locator("[data-canvas-selection-outline]");
  await expect
    .poll(async () => {
      const box = await outline.boundingBox();
      return box === null
        ? Infinity
        : Math.abs(box.y + box.height / 2 - last.y);
    })
    .toBeLessThan(2);
});

test("a plain click selects the element", async ({ page }) => {
  await open(page);
  await selectFirst(page);
});

test("a Shift-click selects the element clicked, as a plain click does", async ({
  page,
}) => {
  await open(page);
  await selectFirst(page);

  await shiftClick(page, "second");

  await expect.poll(() => selectedTid(page)).toBe("second");
});

type Mark = "rect" | "oval" | "line" | "arrow" | "pen";

const MARK_KEYS: Readonly<Record<Mark, string>> = {
  rect: "r",
  oval: "o",
  line: "l",
  arrow: "a",
  pen: "p",
};

function markNode(page: Page, mark: Mark): Locator {
  return page.locator(`.react-flow__node-${mark}`);
}

/** Presses at the first point, moves through the rest and lets go. */
async function drag(page: Page, path: readonly Point[]): Promise<void> {
  const [from, ...through] = path;
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  for (const to of through) await page.mouse.move(to.x, to.y, { steps: 5 });
  await page.mouse.up();
}

/** Draws a mark with the canvas's own tool, along points of the screen. */
async function draw(
  page: Page,
  mark: Mark,
  path: readonly Point[],
): Promise<void> {
  await page.getByRole("application", { name: "Canvas", exact: true }).focus();
  await page.keyboard.press(MARK_KEYS[mark]);
  await expect(page.getByLabel(`Draw ${mark}`)).toBeVisible();
  await drag(page, path);
  await expect(markNode(page, mark)).toBeVisible();
  // The pen stays in hand after a stroke.
  await page.keyboard.press("v");
  await expect(page.getByLabel(`Draw ${mark}`)).toBeHidden();
}

async function drawOnBoard(
  page: Page,
  mark: Mark,
  from: Point,
  to: Point,
): Promise<void> {
  await draw(page, mark, [
    await onScreen(page, from),
    await onScreen(page, to),
  ]);
}

async function deselect(page: Page): Promise<void> {
  await page.keyboard.press("Escape");
  await expect(page.locator(".react-flow__node.selected")).toHaveCount(0);
}

async function zoomTo(page: Page, percent: "50%" | "200%"): Promise<void> {
  await page.getByRole("button", { name: /, zoom$/ }).click();
  await page.getByRole("menuitem", { name: percent, exact: true }).click();
  await expect(
    page.getByRole("button", { name: `${percent}, zoom` }),
  ).toBeVisible();
}

test("a press inside a rectangle drawn over a board reaches the board", async ({
  page,
}) => {
  await open(page);
  await selectFirst(page);
  // Around both of the board's elements.
  await drawOnBoard(page, "rect", { x: 8, y: 8 }, { x: 340, y: 130 });

  await click(page, "second");

  await expect.poll(() => selectedTid(page)).toBe("second");
});

test("a board element picked through a rectangle leaves the rectangle on top", async ({
  page,
}) => {
  await open(page);
  await selectFirst(page);
  // Its bottom line lies over the board, clear of both elements.
  await drawOnBoard(page, "rect", { x: 8, y: 8 }, { x: 600, y: 380 });
  await click(page, "second");
  await expect.poll(() => selectedTid(page)).toBe("second");

  const onLine = await onScreen(page, { x: 300, y: 379 });
  await page.mouse.click(onLine.x, onLine.y);

  await expect(markNode(page, "rect")).toHaveClass(/selected/);
});

test("a press inside a diagonal arrow's box, away from the arrow, reaches the board", async ({
  page,
}) => {
  await open(page);
  await selectFirst(page);
  // The second element is inside the arrow's box and well above its line.
  await drawOnBoard(page, "arrow", { x: 20, y: 30 }, { x: 220, y: 220 });

  await click(page, "second");

  await expect.poll(() => selectedTid(page)).toBe("second");
});

test("a press just beside a mark's thin line selects the mark", async ({
  page,
}) => {
  await open(page);
  // Each press is 5 board pixels, 3 on screen at this zoom, off the middle of
  // the ink: beside what is painted, within the band.
  const marks = [
    { mark: "rect", from: [360, 20], to: [480, 100], press: [366, 60] },
    { mark: "oval", from: [500, 20], to: [620, 100], press: [507, 60] },
    { mark: "line", from: [360, 160], to: [600, 160], press: [480, 165] },
    { mark: "arrow", from: [360, 200], to: [600, 300], press: [478, 255] },
    { mark: "pen", from: [360, 350], to: [600, 350], press: [480, 355] },
  ] as const;
  for (const { mark, from, to } of marks)
    await drawOnBoard(
      page,
      mark,
      { x: from[0], y: from[1] },
      { x: to[0], y: to[1] },
    );

  for (const { mark, press } of marks) {
    const point = await onScreen(page, { x: press[0], y: press[1] });
    await page.mouse.click(point.x, point.y);
    await expect(markNode(page, mark)).toHaveClass(/selected/);
  }
});

for (const zoom of ["50%", "200%"] as const) {
  test(`the band that takes a press on a line is about 12 screen pixels wide at ${zoom}`, async ({
    page,
  }) => {
    await open(page);
    await zoomTo(page, zoom);
    await draw(page, "line", [
      { x: 600, y: 450 },
      { x: 800, y: 450 },
    ]);
    await deselect(page);
    const line = markNode(page, "line");

    await page.mouse.click(700, 459);
    await nextFrames(page, 2);
    await expect(line).not.toHaveClass(/selected/);

    await page.mouse.click(700, 454);
    await expect(line).toHaveClass(/selected/);
  });
}

test("a press on an arrow's tip, and just past it, picks the arrow", async ({
  page,
}) => {
  await open(page);
  await draw(page, "arrow", [
    { x: 600, y: 450 },
    { x: 800, y: 450 },
  ]);

  for (const past of [4, 0]) {
    await deselect(page);
    await page.mouse.click(800 + past, 450);
    await expect(markNode(page, "arrow")).toHaveClass(/selected/);
  }
});

test("a press on an arrow's head picks the arrow where the head is wider than the band", async ({
  page,
}) => {
  await open(page);
  // At this zoom the head is 24px across.
  await zoomTo(page, "200%");
  await draw(page, "arrow", [
    { x: 600, y: 450 },
    { x: 800, y: 450 },
  ]);
  await deselect(page);

  await page.mouse.click(774, 441);

  await expect(markNode(page, "arrow")).toHaveClass(/selected/);
});

test("a pen stroke resized much wider is picked on its ink and not far from it", async ({
  page,
}) => {
  await open(page);
  // An L: down the left side, then a little way along the bottom.
  await draw(page, "pen", [
    { x: 600, y: 300 },
    { x: 600, y: 500 },
    { x: 640, y: 500 },
  ]);
  const pen = markNode(page, "pen");
  await page.mouse.click(600, 380);
  await expect(pen).toHaveClass(/selected/);
  const corner = await centreOf(
    pen.locator(".react-flow__resize-control.handle.bottom.right"),
  );
  await drag(page, [corner, { x: corner.x + 560, y: corner.y }]);
  await expect.poll(async () => (await boxOf(pen)).width).toBeGreaterThan(580);
  await deselect(page);

  // Inside the box, 22px from the middle of the upright and far from the foot.
  await page.mouse.click(622, 380);
  await nextFrames(page, 2);
  await expect(pen).not.toHaveClass(/selected/);

  // Stretched, the upright is 20px of ink: its middle is farther from its
  // outline than the band reaches, and is ink all the same.
  await page.mouse.click(600, 380);
  await expect(pen).toHaveClass(/selected/);
});

test("a selected rectangle dragged by its line moves, and by a corner resizes", async ({
  page,
}) => {
  await open(page);
  await drawOnBoard(page, "rect", { x: 360, y: 120 }, { x: 480, y: 220 });
  const rect = markNode(page, "rect");
  const drawn = await boxOf(rect);

  // Where the box's right edge control lies on the line.
  const edge = await boxOf(
    rect.locator(".react-flow__resize-control.line.right"),
  );
  const onLine = { x: edge.x + edge.width / 2, y: edge.y + edge.height / 4 };
  await drag(page, [onLine, { x: onLine.x + 40, y: onLine.y }]);

  await expect
    .poll(async () => (await boxOf(rect)).x - drawn.x)
    .toBeGreaterThan(25);
  const moved = await boxOf(rect);
  expect(Math.abs(moved.width - drawn.width)).toBeLessThan(2);

  const corner = await centreOf(
    rect.locator(".react-flow__resize-control.handle.bottom.right"),
  );
  await drag(page, [corner, { x: corner.x + 40, y: corner.y + 30 }]);

  await expect
    .poll(async () => (await boxOf(rect)).width - moved.width)
    .toBeGreaterThan(35);
  expect((await boxOf(rect)).height - moved.height).toBeGreaterThan(25);
});
