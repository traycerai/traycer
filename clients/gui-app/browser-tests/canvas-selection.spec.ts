import { expect, test, type FrameLocator, type Page } from "@playwright/test";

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

async function drag(page: Page, from: Point, to: Point): Promise<void> {
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(to.x, to.y, { steps: 5 });
  await page.mouse.up();
}

/** Draws a mark with the canvas's own tool, between two points of the board. */
async function draw(
  page: Page,
  mark: Mark,
  from: Point,
  to: Point,
): Promise<void> {
  await page.getByRole("application", { name: "Canvas", exact: true }).focus();
  await page.keyboard.press(MARK_KEYS[mark]);
  await expect(page.getByLabel(`Draw ${mark}`)).toBeVisible();
  await drag(page, await onScreen(page, from), await onScreen(page, to));
  await expect(page.locator(`.react-flow__node-${mark}`)).toBeVisible();
  // The pen stays in hand after a stroke.
  await page.keyboard.press("v");
  await expect(page.getByLabel(`Draw ${mark}`)).toBeHidden();
}

test("a press inside a rectangle drawn over a board reaches the board", async ({
  page,
}) => {
  await open(page);
  await selectFirst(page);
  // Around both of the board's elements.
  await draw(page, "rect", { x: 8, y: 8 }, { x: 340, y: 130 });

  await click(page, "second");

  await expect.poll(() => selectedTid(page)).toBe("second");
});

test("a press inside a diagonal arrow's box, away from the arrow, reaches the board", async ({
  page,
}) => {
  await open(page);
  await selectFirst(page);
  // The second element is inside the arrow's box and well above its line.
  await draw(page, "arrow", { x: 20, y: 30 }, { x: 220, y: 220 });

  await click(page, "second");

  await expect.poll(() => selectedTid(page)).toBe("second");
});

test("a press just beside a mark's thin line selects the mark", async ({
  page,
}) => {
  await open(page);
  // Each press is 5px off the middle of the ink, which is 2 to 4px wide.
  const marks = [
    { mark: "rect", from: [360, 20], to: [480, 100], press: [366, 60] },
    { mark: "oval", from: [500, 20], to: [620, 100], press: [507, 60] },
    { mark: "line", from: [360, 160], to: [600, 160], press: [480, 165] },
    { mark: "arrow", from: [360, 200], to: [600, 300], press: [478, 255] },
    { mark: "pen", from: [360, 350], to: [600, 350], press: [480, 355] },
  ] as const;
  for (const { mark, from, to } of marks)
    await draw(page, mark, { x: from[0], y: from[1] }, { x: to[0], y: to[1] });

  for (const { mark, press } of marks) {
    const point = await onScreen(page, { x: press[0], y: press[1] });
    await page.mouse.click(point.x, point.y);
    await expect(page.locator(`.react-flow__node-${mark}`)).toHaveClass(
      /selected/,
    );
  }
});

test("a selected rectangle still resizes by a corner handle and by an edge", async ({
  page,
}) => {
  await open(page);
  await draw(page, "rect", { x: 360, y: 120 }, { x: 480, y: 220 });
  const rect = page.locator(".react-flow__node-rect");
  const drawn = await boxOf(rect);

  const corner = await centreOf(
    rect.locator(".react-flow__resize-control.handle.bottom.right"),
  );
  await drag(page, corner, { x: corner.x + 40, y: corner.y + 30 });

  await expect
    .poll(async () => (await boxOf(rect)).width - drawn.width)
    .toBeGreaterThan(35);
  const widened = await boxOf(rect);
  expect(widened.height - drawn.height).toBeGreaterThan(25);

  // The edge's control lies on the ink, so losing the press to the ink would
  // move the rectangle instead.
  const edge = await boxOf(
    rect.locator(".react-flow__resize-control.line.right"),
  );
  const onEdge = {
    x: edge.x + edge.width / 2,
    y: edge.y + edge.height / 4,
  };
  await drag(page, onEdge, { x: onEdge.x + 30, y: onEdge.y });

  await expect
    .poll(async () => (await boxOf(rect)).width - widened.width)
    .toBeGreaterThan(25);
  expect(Math.abs((await boxOf(rect)).x - widened.x)).toBeLessThan(2);
});
