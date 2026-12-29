import { expect, test, type Locator, type Page } from "@playwright/test";

import { drag, draw, markNode } from "./support/canvas-draw.ts";
import {
  board,
  serveBoardsFromPage,
  walkBothPagesInFullView,
} from "./support/canvas-play.ts";
import { expectTypingAtCaret, typeAndStepBack } from "./support/comment-box.ts";
import {
  centreOf,
  fixture,
  nextFrames,
  wheelsDelivered,
  type Point,
} from "./support/fixtures.ts";

// Browser regressions for canvas Play and fullscreen: claims jsdom cannot
// decide because they depend on the SAME iframe document surviving the
// fullscreen transitions (the current tile is absolute-positioned, with no
// manual top-layer popover) and on real wheel/paint behaviour (ctrl-wheel
// zoom, Fit/Fill width). Store rules and the toolbar's own button wiring stay
// in Vitest (`components/canvas-artifact/__tests__/`); this file only proves
// what a real browser session shows.

test.use({ viewport: { width: 1400, height: 900 }, actionTimeout: 10_000 });

interface PlayProbe {
  readonly ready: boolean;
  readonly splitCanvasPane: () => string | null;
  readonly closeCanvasPane: (paneId: string) => void;
  readonly addPointThread: () => void;
  readonly addItemThread: (noteId: string, threadId: string) => void;
  readonly draftAnchor: () => unknown;
  /** With `?teammate`, someone else changes boards and the reading order. */
  readonly changeAsTeammate: (change: {
    readonly boards: Readonly<
      Record<string, Readonly<Record<string, string | number>>>
    >;
    readonly order: readonly string[];
  }) => void;
  readonly addNote: (
    noteId: string,
    note: Readonly<Record<string, string | number>>,
  ) => void;
  readonly addSavingComment: (
    threadId: string,
    on: { readonly noteId: string } | { readonly elementId: string },
  ) => void;
  readonly addSecondThreadOnBoardA: () => void;
  readonly makeBoardBThreadOlder: () => void;
  readonly seedSidebarPinLayout: () => void;
  readonly rewriteBoardA: () => void;
  readonly holdBoardReloadRead: () => void;
  readonly isBoardReloadReadHeld: () => boolean;
  readonly releaseBoardReloadRead: () => void;
  readonly isBoardReloadReadComplete: () => boolean;
  readonly publishStampedBoardA: () => boolean;
  readonly changeStylesheet: () => void;
  readonly serve: (url: string) => Promise<{
    readonly status: number;
    readonly mediaType: string;
    readonly base64: string;
  }>;
}
interface ProbeWindow extends Window {
  __playProbe?: PlayProbe;
}
/** What board A's page on screen showed, sampled on every painted frame. */
interface ShownNames {
  readonly names: readonly string[];
  readonly blankFrames: number;
}
interface NameWatcherWindow extends Window {
  __boardNames?: WeakMap<MessageEventSource, string>;
  __shownNames?: () => ShownNames;
}
interface PinWatchResult {
  readonly frames: number;
  readonly missingFrames: number;
}
interface PinWatcherWindow extends Window {
  __stopPinWatcher?: () => PinWatchResult;
}
interface LaggingSchedulerWindow extends Window {
  __lagNextPassiveTurns?: (turns: number) => void;
  __deferredPassiveTurns?: () => number;
}

function canvasSurface(page: Page) {
  return page.getByRole("application", { name: "Canvas", exact: true });
}

async function tokenOf(page: Page, title: string): Promise<string> {
  return board(page, title).locator('[data-tid="token"]').innerText();
}

async function loadCanvas(page: Page, query: string): Promise<void> {
  await page.goto(`${fixture("canvas-play")}${query}`);
  await page.waitForFunction(
    () => (window as ProbeWindow).__playProbe?.ready === true,
  );
  // The positive event: both boards' pages are drawn.
  await expect(board(page, "A").locator('[data-tid="name"]')).toHaveText("A");
  await expect(board(page, "B").locator('[data-tid="name"]')).toHaveText("B");
}

async function open(page: Page): Promise<void> {
  await serveBoardsFromPage(page, "");
  await loadCanvas(page, "");
}

/** How long one click may take to focus the board before it is treated as
 *  having hit the previous frame. Focusing the iframe is the hit test's
 *  result: the parent document's element at the point can already be the new
 *  board while Chrome still routes the click to the previous frame. */
const BOARD_HIT_WAIT_MS = 300;

/**
 * Click the centre of the board until that click focuses its frame. Chrome
 * routes the click from the last compositor frame, so a parent animation
 * frame can leave the previous board owning the point after the step has
 * painted the new board into the DOM. A click that focused the previous
 * frame is not the press under test; the one that focuses this frame is.
 */
async function clickWhenBoardOwnsPoint(
  page: Page,
  title: string,
): Promise<void> {
  const iframe = page.locator(`iframe[title="${title}"]`);
  await expect
    .poll(
      async () => {
        const box = await iframe.boundingBox();
        if (box === null) return "no-box";
        await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
        try {
          await page.waitForFunction(
            (frameTitle) =>
              document.activeElement?.getAttribute("title") === frameTitle,
            title,
            { timeout: BOARD_HIT_WAIT_MS },
          );
        } catch {
          // The click focused another frame. The compositor has not caught up.
          return "stale";
        }
        return "owned";
      },
      {
        message:
          "no click was delivered to the step's frame, so the press would still hit the previous board",
      },
    )
    .toBe("owned");
}

/** The centre of an element of a board's page, where the canvas draws it. */
async function pointOnBoard(
  within: Page | Locator,
  title: string,
  selector: string,
): Promise<{ readonly x: number; readonly y: number }> {
  const frameBox = await boxOf(within.locator(`iframe[title="${title}"]`));
  const inBoard = await board(within, title)
    .locator(selector)
    .evaluate((element) => {
      const rect = element.getBoundingClientRect();
      return {
        x: rect.x + rect.width / 2,
        y: rect.y + rect.height / 2,
        viewportWidth: innerWidth,
      };
    });
  const scale = frameBox.width / inBoard.viewportWidth;
  return {
    x: frameBox.x + inBoard.x * scale,
    y: frameBox.y + inBoard.y * scale,
  };
}

test("a canvas keeps its zoom, its place and comment mode when its pane is split and when the new pane closes", async ({
  page,
}) => {
  await serveBoardsFromPage(page, "");
  await loadCanvas(page, "?inPane");

  const zoomReadout = page.getByRole("button", { name: /, zoom$/ });
  await zoomReadout.click();
  await page.getByRole("menuitem", { name: "50%", exact: true }).click();
  await expect(zoomReadout).toHaveAccessibleName("50%, zoom");
  await waitForViewportSteady(page);
  const boardA = page.locator('iframe[title="A"]');
  const zoomed = await boxOf(boardA);
  // Below both boards, so the wheel reaches the canvas and moves it.
  await page.mouse.move(700, 700);
  await wheelsDelivered(page, [{ deltaX: -80, deltaY: -60 }], 0);
  // Otherwise a wheel that moved nothing would leave the move itself untested.
  await expect
    .poll(async () => (await boxOf(boardA)).x - zoomed.x)
    .toBeGreaterThan(40);
  await waitForViewportSteady(page);
  await commentsToggle(page).click();

  const placed = await boxOf(boardA);
  async function expectViewKept(): Promise<void> {
    await expect(zoomReadout).toHaveAccessibleName("50%, zoom");
    await expect.poll(() => boxOf(boardA)).toEqual(placed);
    await expect(commentsToggle(page)).toHaveAttribute("aria-pressed", "true");
  }
  await expectViewKept();

  const addedPaneId = await page.evaluate(
    () => (window as ProbeWindow).__playProbe?.splitCanvasPane() ?? null,
  );
  if (addedPaneId === null) throw new Error("the split added no pane");
  const resizeHandle = page.getByRole("slider", { name: "Resize pane" });
  await expect(resizeHandle).toBeVisible();
  await expectViewKept();

  await page.evaluate(
    (paneId) => (window as ProbeWindow).__playProbe?.closeCanvasPane(paneId),
    addedPaneId,
  );
  await expect(resizeHandle).toHaveCount(0);
  await expectViewKept();
});

test("a canvas opens with the title over its first row below the tools bar", async ({
  page,
}) => {
  await serveBoardsFromPage(page, "");
  await page.goto(`${fixture("canvas-play")}?rowTitle`);
  const title = page.locator('.react-flow__node[data-id="note:row-title"]');
  await expect(title).toBeVisible();

  const toolsBar = await boxOf(
    page.getByRole("toolbar", { name: "Canvas tools" }),
  );
  expect((await boxOf(title)).y).toBeGreaterThanOrEqual(
    toolsBar.y + toolsBar.height,
  );
  await expect(
    page.locator(
      '.react-flow__node[data-id="board:boards/a.html"] [data-canvas-board-handle]',
    ),
  ).toBeInViewport({ ratio: 1 });
});

test.describe("fullscreen keeps the same running board", () => {
  test("entering and leaving fullscreen never reloads the board", async ({
    page,
  }) => {
    await open(page);
    const before = await tokenOf(page, "A");

    await page.getByRole("button", { name: "Play A fullscreen" }).click();
    await expect(canvasSurface(page)).toHaveAttribute(
      "data-canvas-fullscreen",
      "true",
    );
    expect(await tokenOf(page, "A")).toBe(before);

    await page.getByRole("button", { name: "Back to canvas" }).click();
    await expect(canvasSurface(page)).not.toHaveAttribute(
      "data-canvas-fullscreen",
      "true",
    );
    expect(await tokenOf(page, "A")).toBe(before);
  });

  test("switching the fullscreen board keeps both boards' own documents running", async ({
    page,
  }) => {
    await open(page);
    const tokenA = await tokenOf(page, "A");
    const tokenB = await tokenOf(page, "B");

    await page.getByRole("button", { name: "Play A fullscreen" }).click();
    await page.getByRole("button", { name: "Choose board" }).click();
    await page.getByRole("menuitem", { name: "B" }).click();

    await expect(board(page, "B").locator('[data-tid="name"]')).toHaveText("B");
    expect(await tokenOf(page, "B")).toBe(tokenB);
    // A kept running in the background the whole time, off screen.
    expect(await tokenOf(page, "A")).toBe(tokenA);

    await page.getByRole("button", { name: "Back to canvas" }).click();
    expect(await tokenOf(page, "A")).toBe(tokenA);
    expect(await tokenOf(page, "B")).toBe(tokenB);
  });
});

test.describe("fullscreen steps through the reading order", () => {
  // Real input is the claim: a button that becomes disabled while focused
  // drops focus in Chrome, so the handoff to the other stepper is what keeps
  // a later arrow press inside the surface; and a key pressed INSIDE the
  // board's frame only reaches the app through the sandbox bridge's replay.
  test("the header steppers and a real arrow press, on the surface and inside the board", async ({
    page,
  }) => {
    await open(page);
    await page.getByRole("button", { name: "Play A fullscreen" }).click();
    await expect(fullscreenBoardChoice(page)).toHaveText("A");

    const next = page.getByRole("button", { name: "Next board" });
    const previous = page.getByRole("button", { name: "Previous board" });
    await expect(previous).toBeDisabled();
    await next.click();
    await expect(fullscreenBoardChoice(page)).toHaveText("B");
    await expect(next).toBeDisabled();
    await expect(previous).toBeFocused();

    await page.keyboard.press("ArrowLeft");
    await expect(fullscreenBoardChoice(page)).toHaveText("A");

    // Click into the running board so its document owns the keyboard, then
    // step from there. By coordinates: the fullscreen frame is scaled, and
    // the claim is that a real press inside it reaches the app. The click
    // is repeated until it focuses A's frame: that focus is the hit test
    // the press used, and a parent frame can leave B owning the point.
    await clickWhenBoardOwnsPoint(page, "A");
    await page.keyboard.press("ArrowRight");
    await expect(fullscreenBoardChoice(page)).toHaveText("B");
    await expect(canvasSurface(page)).toHaveAttribute(
      "data-canvas-fullscreen",
      "true",
    );

    // The board just stepped away from is hidden, and the keyboard must not
    // stay with it: with no click in between, a second press has to step
    // again instead of going to A's hidden frame.
    await page.keyboard.press("ArrowLeft");
    await expect(fullscreenBoardChoice(page)).toHaveText("A");
  });
});

// A frame that changes places in the document loads again, and there it cannot:
// the board would say that it could not load.
test("keeps the pages of the boards that full view has run, as the canvas page is turned", async ({
  page,
}) => {
  await walkBothPagesInFullView(page);
  await page.getByRole("button", { name: "Back to canvas" }).click();
  const pages = page.getByRole("button", { name: "Pages", exact: true });
  await expect(pages).toHaveText("Page 2");
  // Each load of a page writes a token of its own into it.
  const ofA = await tokenOf(page, "A");
  const ofC = await tokenOf(page, "C");

  await pages.click();
  await page.getByRole("button", { name: "Page", exact: true }).click();
  await expect(pages).toHaveText("Page");

  expect(await tokenOf(page, "A")).toBe(ofA);
  expect(await tokenOf(page, "C")).toBe(ofC);
});

const BOARD_A = "boards/a.html";
const BOARD_B = "boards/b.html";
const BOARD_C = "boards/c.html";

/** With `?teammate`, someone else changes boards and the reading order. */
function changeAsTeammate(
  page: Page,
  boards: Readonly<Record<string, Readonly<Record<string, string | number>>>>,
  order: readonly string[],
): Promise<void> {
  return page.evaluate(
    (change) => (window as ProbeWindow).__playProbe?.changeAsTeammate(change),
    { boards, order },
  );
}

test("keeps the pages of the boards as someone else reorders them under full view", async ({
  page,
}) => {
  await walkBothPagesInFullView(page);
  const ofA = await tokenOf(page, "A");
  const ofC = await tokenOf(page, "C");

  await changeAsTeammate(page, {}, [BOARD_B, BOARD_A, BOARD_C]);
  // The order has arrived: C, between the other two until now, is the last.
  await expect(page.getByRole("button", { name: "Next board" })).toBeDisabled();
  await expect(fullscreenBoardChoice(page)).toHaveText("C");

  expect(await tokenOf(page, "C")).toBe(ofC);
  await page.getByRole("button", { name: "Back to canvas" }).click();
  expect(await tokenOf(page, "A")).toBe(ofA);
});

test("draws the later of two overlapping boards in reading order on top, also once someone else reorders them", async ({
  page,
}) => {
  await serveBoardsFromPage(page, "");
  await loadCanvas(page, "?teammate");
  /** The node on top in the middle of where the two boards overlap. */
  const onTop = async (): Promise<string | null> => {
    const a = await boxOf(page.locator('iframe[title="A"]'));
    const b = await boxOf(page.locator('iframe[title="B"]'));
    return page.evaluate(
      ({ x, y }) =>
        document
          .elementFromPoint(x, y)
          ?.closest(".react-flow__node")
          ?.getAttribute("data-id") ?? null,
      { x: (b.x + a.x + a.width) / 2, y: a.y + a.height / 2 },
    );
  };
  // Board B over the right part of board A.
  await changeAsTeammate(page, { [BOARD_B]: { x: 300 } }, [BOARD_A, BOARD_B]);
  await expect.poll(onTop).toBe(`board:${BOARD_B}`);

  await changeAsTeammate(page, {}, [BOARD_B, BOARD_A]);

  await expect.poll(onTop).toBe(`board:${BOARD_A}`);
});

// A frame put before others moves none of them: a board takes its place in the
// reading order there, and theirs are not loaded again.
test("puts a board that comes to the page later in its reading place in the document, and reloads no other", async ({
  page,
}) => {
  await serveBoardsFromPage(page, "");
  await page.goto(`${fixture("canvas-play")}?threeBoards`);
  const ofA = await tokenOf(page, "A");
  const ofC = await tokenOf(page, "C");

  // Board B, on the second page until now, between the two here.
  await changeAsTeammate(page, { [BOARD_B]: { page: "page" } }, [
    BOARD_A,
    BOARD_B,
    BOARD_C,
  ]);
  await expect(board(page, "B").locator('[data-tid="name"]')).toHaveText("B");

  await expect
    .poll(() =>
      page
        .locator(".react-flow__node iframe")
        .evaluateAll((frames) =>
          frames.map((frame) => frame.getAttribute("title")),
        ),
    )
    .toEqual(["A", "B", "C"]);
  expect(await tokenOf(page, "A")).toBe(ofA);
  expect(await tokenOf(page, "C")).toBe(ofC);
});

// Tab goes by the order in the document, where a board that was dropped while
// its page was away must not come back behind one that stayed loaded.
test("tabs into the boards in reading order after the page is turned away and back", async ({
  page,
}) => {
  await serveBoardsFromPage(page, "");
  await page.goto(`${fixture("canvas-play")}?threeBoards`);
  await expect(board(page, "C").locator('[data-tid="name"]')).toHaveText("C");
  // Full view of C keeps it loaded while its page is away, and A is not.
  await page.getByRole("button", { name: "Play C fullscreen" }).click();
  await page.getByRole("button", { name: "Back to canvas" }).click();
  const pages = page.getByRole("button", { name: "Pages", exact: true });
  for (const name of ["Page 2", "Page"]) {
    await pages.click();
    await page.getByRole("button", { name, exact: true }).click();
    // The closed menu hands the keyboard to its button from a timer.
    await expect(pages).toBeFocused();
  }

  await page.getByRole("application", { name: "Canvas", exact: true }).focus();
  await page.keyboard.press("Tab");

  await expect(
    page.locator(`.react-flow__node[data-id="board:${BOARD_A}"]`),
  ).toBeFocused();
});

/**
 * Click a control in board A by the coordinates its scaled frame shows, until
 * that click focuses the control. Playwright's own click maps a control's
 * frame-local box straight onto the page, but the fullscreen frame is scaled,
 * so it lands on the wrong point; the scale is the frame's drawn width over
 * the board's own viewport width. Entering fullscreen is a parent frame like
 * a step (see `clickWhenBoardOwnsPoint`): a click routed from the compositor
 * frame before it misses the control, and the one that focuses it is the
 * press under test.
 */
async function clickControlInScaledBoard(
  page: Page,
  testId: string,
): Promise<void> {
  const frame = page.locator('iframe[title="A"]');
  const target = board(page, "A").locator(`[data-tid="${testId}"]`);
  await expect
    .poll(
      async () => {
        const frameBox = await frame.boundingBox();
        if (frameBox === null) return "no-box";
        const control = await target.evaluate((element) => {
          const rect = element.getBoundingClientRect();
          return {
            x: rect.x + rect.width / 2,
            y: rect.y + rect.height / 2,
            viewportWidth: innerWidth,
          };
        });
        const scale = frameBox.width / control.viewportWidth;
        await page.mouse.click(
          frameBox.x + control.x * scale,
          frameBox.y + control.y * scale,
        );
        try {
          await expect(target).toBeFocused({ timeout: BOARD_HIT_WAIT_MS });
        } catch {
          // The click missed the control. The compositor has not caught up.
          return "missed";
        }
        return "focused";
      },
      {
        message: `no click was delivered to board A's "${testId}" control`,
      },
    )
    .toBe("focused");
}

test.describe("Escape and arrows around a board's own controls", () => {
  async function playAFullscreen(page: Page): Promise<void> {
    await open(page);
    await page.getByRole("button", { name: "Play A fullscreen" }).click();
    await expect(fullscreenBoardChoice(page)).toHaveText("A");
    await expect(canvasSurface(page)).toHaveAttribute(
      "data-canvas-fullscreen",
      "true",
    );
  }

  const field = (page: Page) => board(page, "A").locator('[data-tid="field"]');
  const checkbox = (page: Page) =>
    board(page, "A").locator('[data-tid="check"]');

  test("an arrow in a text field moves its caret and leaves the board", async ({
    page,
  }) => {
    await playAFullscreen(page);
    await clickControlInScaledBoard(page, "field");
    await page.keyboard.type("hello");
    await page.keyboard.press("ArrowLeft");
    await page.keyboard.press("ArrowLeft");

    // Typing at the caret proves where it stopped, which a selection read
    // would only restate.
    await page.keyboard.type("X");
    await expect(field(page)).toHaveValue("helXlo");
    await expect(fullscreenBoardChoice(page)).toHaveText("A");
  });

  // Escape out of a field must not throw the person out of fullscreen: the
  // first press only releases the keyboard, so the next arrow steps and the
  // next Escape leaves.
  test("Escape in a text field releases it, then an arrow steps and Escape leaves", async ({
    page,
  }) => {
    await playAFullscreen(page);
    await clickControlInScaledBoard(page, "field");
    await page.keyboard.type("hello");
    await page.keyboard.press("Escape");

    await expect(field(page)).not.toBeFocused();
    await expect(fullscreenBoardChoice(page)).toHaveText("A");
    await expect(canvasSurface(page)).toHaveAttribute(
      "data-canvas-fullscreen",
      "true",
    );

    await page.keyboard.press("ArrowRight");
    await expect(fullscreenBoardChoice(page)).toHaveText("B");

    await page.keyboard.press("Escape");
    await expect(canvasSurface(page)).not.toHaveAttribute(
      "data-canvas-fullscreen",
      "true",
    );
  });

  test("Escape with no control focused leaves fullscreen", async ({ page }) => {
    await playAFullscreen(page);
    await clickWhenBoardOwnsPoint(page, "A");
    await page.keyboard.press("Escape");
    await expect(canvasSurface(page)).not.toHaveAttribute(
      "data-canvas-fullscreen",
      "true",
    );
  });

  test("a clicked checkbox does not hold the arrows", async ({ page }) => {
    await playAFullscreen(page);
    await clickControlInScaledBoard(page, "check");
    await expect(checkbox(page)).toBeFocused();
    await page.keyboard.press("ArrowRight");
    await expect(fullscreenBoardChoice(page)).toHaveText("B");
  });
});

/**
 * Rewrites board A's file and resolves once its old page is gone, with how
 * long that page stayed over the new one: 0 when it went at the swap.
 */
function coverTimeOfRewrite(page: Page): Promise<number> {
  return page.evaluate(
    () =>
      new Promise<number>((resolve) => {
        const old = document.querySelector('iframe[title="A"]');
        if (old === null) throw new Error("board A has no frame");
        let swappedAt: number | null = null;
        const observer = new MutationObserver(() => {
          const now = performance.now();
          // The new page takes the name, and the old one stays without it.
          if (!old.hasAttribute("title")) swappedAt ??= now;
          if (old.isConnected) return;
          observer.disconnect();
          resolve(now - (swappedAt ?? now));
        });
        observer.observe(document, {
          subtree: true,
          childList: true,
          attributeFilter: ["title"],
        });
        (window as ProbeWindow).__playProbe?.rewriteBoardA();
      }),
  );
}

test.describe("the old page over an edited board's new one", () => {
  // Chromium doesn't draw a page that is completely hidden, and such a page
  // reports no paint, so only the one-second limit would take the old page
  // away. Now and then it draws one all the same, more often one that is quick
  // to draw: hence the shadows, and three canvases.
  test("goes once the new page has painted, well before the limit", async ({
    page,
  }) => {
    const row =
      '<p style="border-radius:9px;box-shadow:0 2px 9px">A long board</p>';
    await serveBoardsFromPage(page, row.repeat(2500));
    const covered: number[] = [];
    for (let canvas = 0; canvas < 3; canvas += 1) {
      await loadCanvas(page, "");
      covered.push(await coverTimeOfRewrite(page));
    }

    expect(Math.max(...covered)).toBeLessThan(700);
  });
});

// Only a real browser lays a list out, so only here can it be scrolled, and the
// replacement scroll it before it takes the screen.
test("a list scrolled inside a board keeps its place when the board's file is rewritten", async ({
  page,
}) => {
  await serveBoardsFromPage(
    page,
    `<ul style="flex:none;height:120px;margin:0;overflow:auto">${"<li>row</li>".repeat(60)}</ul>`,
  );
  await loadCanvas(page, "");
  const list = board(page, "A").locator("ul");
  await list.evaluate(
    (element) =>
      new Promise<void>((resolve) => {
        element.addEventListener("scroll", () => resolve(), { once: true });
        element.scrollTop = 200;
      }),
  );

  await page.evaluate(() =>
    (window as ProbeWindow).__playProbe?.rewriteBoardA(),
  );

  // The frame named "A" shows the new heading only once it has the screen.
  await expect(board(page, "A").locator('[data-tid="name"]')).toHaveText("A2");
  expect(await list.evaluate((element) => element.scrollTop)).toBe(200);
});

// A board's frame replaced while it holds the keyboard (its file rewritten
// while shown, as an agent's edit does) leaves nothing focused; full view
// still hears the arrows and Escape. The old frame gives the keyboard up at
// the swap, not when it goes.
test.describe("the keyboard after a board's frame is replaced", () => {
  const boardAHasFocus = (page: Page) =>
    board(page, "A")
      .locator("body")
      .evaluate(() => document.hasFocus());

  async function openFullViewWithKeyboardInBoardA(page: Page): Promise<void> {
    await open(page);
    await page.getByRole("button", { name: "Play A fullscreen" }).click();
    await expect(fullscreenBoardChoice(page)).toHaveText("A");
    // The frame being the active element is not yet its page holding the
    // keyboard, and without that the press would reach the surface either
    // way, so the click repeats until the page reports the focus.
    const frame = page.locator('iframe[title="A"]');
    await expect
      .poll(async () => {
        const box = await frame.boundingBox();
        if (box === null) return false;
        await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
        return boardAHasFocus(page);
      })
      .toBe(true);
  }

  /** No page reports its paint, so an old page stays for its whole second. */
  async function withholdPaintReports(page: Page): Promise<void> {
    await page.addInitScript(() => {
      if (window === window.top) return;
      window.PerformanceObserver = class extends PerformanceObserver {
        override observe(): void {}
      };
    });
  }

  const oldPage = (page: Page) => page.locator("iframe[inert]");

  async function rewriteBoardAUntilCovered(page: Page): Promise<void> {
    await page.evaluate(() =>
      (window as ProbeWindow).__playProbe?.rewriteBoardA(),
    );
    await page.waitForFunction(
      () => document.querySelector("iframe[inert]") !== null,
    );
  }

  test("an arrow still steps to the next board once the shown board's file was rewritten", async ({
    page,
  }) => {
    await openFullViewWithKeyboardInBoardA(page);

    await page.evaluate(() =>
      (window as ProbeWindow).__playProbe?.rewriteBoardA(),
    );
    await expect(board(page, "A").locator('[data-tid="name"]')).toHaveText(
      "A2",
    );
    await page.keyboard.press("ArrowRight");

    await expect(fullscreenBoardChoice(page)).toHaveText("B");
  });

  test("an arrow steps while the old page still covers the new one", async ({
    page,
  }) => {
    await withholdPaintReports(page);
    await openFullViewWithKeyboardInBoardA(page);

    await rewriteBoardAUntilCovered(page);
    await page.keyboard.press("ArrowRight");
    expect(await oldPage(page).count()).toBe(1);

    await expect(fullscreenBoardChoice(page)).toHaveText("B");
  });

  test("a playing board's new page has the keyboard while the old one still covers it", async ({
    page,
  }) => {
    await withholdPaintReports(page);
    await open(page);
    await page.getByRole("button", { name: "Play A on canvas" }).click();
    await expect.poll(() => boardAHasFocus(page)).toBe(true);

    await rewriteBoardAUntilCovered(page);
    await page.keyboard.press("Tab");
    await page.keyboard.type("typed");
    expect(await oldPage(page).count()).toBe(1);

    await expect(board(page, "A").locator('[data-tid="name"]')).toHaveText(
      "A2",
    );
    await expect(board(page, "A").locator('[data-tid="field"]')).toHaveValue(
      "typed",
    );
  });
});

test.describe("per-board Play vs. editing", () => {
  test("Play from one board's button plays that board alone and keeps the editing chrome", async ({
    page,
  }) => {
    await open(page);

    await page.getByRole("button", { name: "Play A on canvas" }).click();

    // Play is per board: A's button becomes its stop control, B keeps its
    // own Play, and the edit toolbar stays up throughout.
    await expect(
      page.getByRole("button", { name: "Stop A (Escape)" }),
    ).toBeVisible();
    await expect(
      page.getByRole("button", { name: "Play B on canvas" }),
    ).toBeVisible();
    await expect(
      page.getByRole("toolbar", { name: "Canvas tools" }),
    ).toBeVisible();

    // One board plays at a time: playing B moves the stop control there.
    await page.getByRole("button", { name: "Play B on canvas" }).click();
    await expect(
      page.getByRole("button", { name: "Play A on canvas" }),
    ).toBeVisible();
    await expect(
      page.getByRole("button", { name: "Stop B (Escape)" }),
    ).toBeVisible();

    await page.getByRole("button", { name: "Stop B (Escape)" }).click();
    await expect(
      page.getByRole("button", { name: "Play B on canvas" }),
    ).toBeVisible();
  });
});

/** How far the one selection outline is centred from `point`, on the screen. */
async function selectionDistanceFrom(
  within: Page | Locator,
  point: { readonly x: number; readonly y: number },
): Promise<number> {
  const outline = within.locator("[data-canvas-selection-outline].ring-1");
  if ((await outline.count()) !== 1) return Number.POSITIVE_INFINITY;
  const box = await boxOf(outline);
  return Math.hypot(
    box.x + box.width / 2 - point.x,
    box.y + box.height / 2 - point.y,
  );
}

test.describe("picking elements on different boards", () => {
  // The browser sends the pointer's release, which picks, and then the click,
  // which selects the element's board.
  test("one click on another board's element selects it", async ({ page }) => {
    await open(page);
    const onA = await pointOnBoard(page, "A", '[data-tid="token"]');
    const onB = await pointOnBoard(page, "B", '[data-tid="token"]');
    // Each board's first pick is retried, as its page may still be starting.
    for (const point of [onB, onA]) {
      await expect(async () => {
        await page.mouse.click(point.x, point.y);
        await expect
          .poll(() => selectionDistanceFrom(page, point), { timeout: 1000 })
          .toBeLessThan(2);
      }).toPass();
    }

    await page.mouse.click(onB.x, onB.y);

    await expect.poll(() => selectionDistanceFrom(page, onB)).toBeLessThan(2);
  });
});

test.describe("fullscreen sizing", () => {
  test("Fit and Fill width change the board's measured width differently", async ({
    page,
  }) => {
    await open(page);
    await page.getByRole("button", { name: "Play A fullscreen" }).click();

    await page.getByRole("button", { name: "Fit" }).click();
    await nextFrames(page, 2);
    const fitBox = await page.locator('iframe[title="A"]').boundingBox();
    if (fitBox === null) throw new Error("the fullscreen board has no box");

    await page.getByRole("button", { name: "Fill width" }).click();
    await nextFrames(page, 2);
    const fillBox = await page.locator('iframe[title="A"]').boundingBox();
    if (fillBox === null) throw new Error("the fullscreen board has no box");

    // Fill stretches the board to the viewport's width; Fit keeps its own
    // aspect ratio, which here is narrower than the 1400px viewport.
    expect(fillBox.width).toBeGreaterThan(fitBox.width);
  });
});

// Board full view carries the artifact's own Expand, which raises the canvas
// over the whole window IN PLACE. Where the raise puts the page's top layer,
// where a label can open at the surface's top edge, and which element holds
// the keyboard when it comes back down are what jsdom cannot decide.
test.describe("board full view expanded over the window", () => {
  const fullscreenAttribute = "data-canvas-fullscreen";
  const expandButton = (page: Page) =>
    page.getByRole("button", { name: "Expand", exact: true });
  const expandedCanvas = (page: Page) =>
    page.getByRole("dialog", { name: "Canvas", exact: true });
  const tooltip = (page: Page) => page.locator('[data-slot="tooltip-content"]');

  async function openFullView(page: Page): Promise<void> {
    await open(page);
    await page.getByRole("button", { name: "Play A fullscreen" }).click();
    await expect(canvasSurface(page)).toHaveAttribute(
      fullscreenAttribute,
      "true",
    );
  }

  /**
   * Whether the raised canvas is the browser's modal top layer. Collapsed, the
   * same `<dialog>` is open too - `open` cannot tell the two apart - but only
   * a `showModal()` dialog matches `:modal`.
   */
  function isModal(page: Page): Promise<boolean> {
    return expandedCanvas(page).evaluate((node) => node.matches(":modal"));
  }

  /**
   * Narrows the tile to what a split pane leaves it, at a window that is
   * still wide enough for the desktop layout (the phone layout has no Expand).
   * The fixture's tile is the flex child of the full-window row.
   */
  async function narrowTile(page: Page, width: number): Promise<void> {
    await canvasSurface(page).evaluate((surface, tileWidth) => {
      let tile = surface.parentElement;
      while (tile !== null && tile.parentElement?.style.width !== "100vw")
        tile = tile.parentElement;
      if (tile === null) throw new Error("the fixture's tile is gone");
      tile.style.flex = "none";
      tile.style.width = `${tileWidth}px`;
    }, width);
    await expect
      .poll(async () => (await canvasSurface(page).boundingBox())?.width)
      .toBe(width);
  }

  /** Raises the canvas from full view and lowers it again with Close. */
  async function raiseAndClose(page: Page): Promise<void> {
    await expandButton(page).click();
    await expect(expandedCanvas(page)).toBeVisible();
    await expandedCanvas(page).getByRole("button", { name: "Close" }).click();
    await expect(expandedCanvas(page)).toBeHidden();
  }

  test("Expand's tooltip opens fully inside the window under the header's top edge", async ({
    page,
  }) => {
    await openFullView(page);

    await expandButton(page).hover();
    await expect(tooltip(page)).toContainText("Expand");
    // The open animation scales and slides the label, so it is measured once
    // it has settled.
    await expect
      .poll(() =>
        tooltip(page).evaluate((label) => label.getAnimations().length),
      )
      .toBe(0);

    const label = await tooltip(page).boundingBox();
    const trigger = await expandButton(page).boundingBox();
    const viewport = page.viewportSize();
    if (label === null || trigger === null || viewport === null)
      throw new Error("the label, its button or the viewport has no box");
    expect(label.y).toBeGreaterThanOrEqual(0);
    expect(label.x).toBeGreaterThanOrEqual(0);
    expect(label.x + label.width).toBeLessThanOrEqual(viewport.width);
    expect(label.y + label.height).toBeLessThanOrEqual(viewport.height);
    // `side="top"` has no room above the header, so the label flips below it
    // instead of covering the button it names.
    expect(label.y).toBeGreaterThanOrEqual(trigger.y + trigger.height);
  });

  test("Expand raises the canvas in place, keeping board full view, Fill width and the running board", async ({
    page,
  }) => {
    await openFullView(page);
    const fillWidth = page.getByRole("button", { name: "Fill width" });
    await fillWidth.click();
    await expect(fillWidth).toHaveAttribute("aria-pressed", "true");
    const before = await tokenOf(page, "A");

    await expandButton(page).click();

    await expect(expandedCanvas(page)).toBeVisible();
    expect(await isModal(page)).toBe(true);
    await expect(canvasSurface(page)).toHaveAttribute(
      fullscreenAttribute,
      "true",
    );
    await expect(fillWidth).toHaveAttribute("aria-pressed", "true");
    await expect(expandButton(page)).toBeHidden();
    expect(await tokenOf(page, "A")).toBe(before);
  });

  test("Close returns to board full view in the tile, the same board running, with Expand holding focus", async ({
    page,
  }) => {
    await openFullView(page);
    const before = await tokenOf(page, "A");

    await raiseAndClose(page);

    await expect(canvasSurface(page)).toHaveAttribute(
      fullscreenAttribute,
      "true",
    );
    await expect(expandButton(page)).toBeFocused();
    expect(await tokenOf(page, "A")).toBe(before);
  });

  test("after Close the arrows still step through the boards", async ({
    page,
  }) => {
    await openFullView(page);
    await raiseAndClose(page);

    await page.keyboard.press("ArrowRight");
    await expect(fullscreenBoardChoice(page)).toHaveText("B");
    await page.keyboard.press("ArrowLeft");
    await expect(fullscreenBoardChoice(page)).toHaveText("A");
  });

  test("Escape leaves board full view on its first press while Expand's tooltip is open", async ({
    page,
  }) => {
    await openFullView(page);
    await raiseAndClose(page);
    // The premise: focus coming back to the button has opened its label.
    await expect(tooltip(page)).toContainText("Expand");

    await page.keyboard.press("Escape");

    await expect(canvasSurface(page)).not.toHaveAttribute(
      fullscreenAttribute,
      "true",
    );
  });

  // The board menu is non-modal, so a header label can open while it is up -
  // and Radix gives Escape to the newest layer, which is then the label.
  test("the first Escape closes the open board menu although Expand's tooltip opened after it, and the second leaves board full view", async ({
    page,
  }) => {
    await openFullView(page);
    await fullscreenBoardChoice(page).click();
    const otherBoard = page.getByRole("menuitem", { name: "B", exact: true });
    await expect(otherBoard).toBeVisible();
    await expandButton(page).hover();
    await expect(tooltip(page)).toContainText("Expand");

    await page.keyboard.press("Escape");
    await expect(otherBoard).toBeHidden();
    await expect(canvasSurface(page)).toHaveAttribute(
      fullscreenAttribute,
      "true",
    );

    await page.keyboard.press("Escape");
    await expect(canvasSurface(page)).not.toHaveAttribute(
      fullscreenAttribute,
      "true",
    );
  });

  // A split pane leaves the tile far narrower than the window, and the
  // header's trailing controls - sizing, Comments, Expand - used to run off
  // its right edge, where the surface clips them.
  for (const width of [390, 240]) {
    test(`Expand stays inside a ${width}px tile and raises the canvas from there`, async ({
      page,
    }) => {
      await openFullView(page);
      await narrowTile(page, width);
      await expect(commentsToggle(page)).toBeVisible();

      const tile = await canvasSurface(page).boundingBox();
      const trigger = await expandButton(page).boundingBox();
      if (tile === null || trigger === null)
        throw new Error("the tile or its Expand button has no box");
      expect(trigger.x).toBeGreaterThanOrEqual(tile.x);
      expect(trigger.x + trigger.width).toBeLessThanOrEqual(
        tile.x + tile.width,
      );

      await expandButton(page).click();

      await expect(expandedCanvas(page)).toBeVisible();
      expect(await isModal(page)).toBe(true);
    });
  }
});

/** `matrix(scaleX, 0, 0, scaleY, translateX, translateY)`, xyflow's own shape. */
function readViewportTransform(matrix: string): {
  readonly scale: number;
  readonly x: number;
  readonly y: number;
} {
  const numbers = matrix
    .replace(/^matrix\(|\)$/g, "")
    .split(",")
    .map((value) => Number.parseFloat(value));
  const [scale, , , , x, y] = numbers;
  return { scale, x, y };
}

function viewportTransform(page: Page) {
  return page
    .locator(".react-flow__viewport")
    .evaluate((el) => getComputedStyle(el).transform);
}

/**
 * Resolves once `centerBoard`'s 200ms move has actually landed the board at
 * the stage's centre - the real target of that animation - rather than
 * inferring "done" from the transform going quiet between two samples, which
 * a sample pair taken before the animation starts can satisfy just as well
 * as one taken after it ends.
 */
async function waitForBoardCentred(page: Page, title: string): Promise<void> {
  const stage = canvasStage(page);
  const iframe = page.locator(`iframe[title="${title}"]`);
  await expect(async () => {
    const stageBox = await stage.boundingBox();
    const iframeBox = await iframe.boundingBox();
    if (stageBox === null || iframeBox === null)
      throw new Error("the stage or the board has no box yet");
    const stageCentre = {
      x: stageBox.x + stageBox.width / 2,
      y: stageBox.y + stageBox.height / 2,
    };
    const iframeCentre = {
      x: iframeBox.x + iframeBox.width / 2,
      y: iframeBox.y + iframeBox.height / 2,
    };
    expect(Math.abs(iframeCentre.x - stageCentre.x)).toBeLessThan(1);
    expect(Math.abs(iframeCentre.y - stageCentre.y)).toBeLessThan(1);
  }).toPass({ timeout: 2000 });
}

/** Waits until everything on the canvas is in sight, and in the middle. */
async function waitForCanvasFitted(page: Page): Promise<void> {
  await expect(async () => {
    const stage = await boxOf(canvasStage(page));
    const nodes = await page
      .locator(".react-flow__node")
      .evaluateAll((elements) =>
        elements.map((element) => {
          const box = element.getBoundingClientRect();
          return {
            left: box.left,
            top: box.top,
            right: box.right,
            bottom: box.bottom,
          };
        }),
      );
    const left = Math.min(...nodes.map((node) => node.left));
    const right = Math.max(...nodes.map((node) => node.right));
    const top = Math.min(...nodes.map((node) => node.top));
    const bottom = Math.max(...nodes.map((node) => node.bottom));
    expect(left).toBeGreaterThan(stage.x);
    expect(top).toBeGreaterThan(stage.y);
    expect(right).toBeLessThan(stage.x + stage.width);
    expect(bottom).toBeLessThan(stage.y + stage.height);
    expect(
      Math.abs((left + right) / 2 - (stage.x + stage.width / 2)),
    ).toBeLessThan(1);
    expect(
      Math.abs((top + bottom) / 2 - (stage.y + stage.height / 2)),
    ).toBeLessThan(1);
  }).toPass({ timeout: 2000 });
}

/**
 * Ctrl-wheel at `cursor` and assert the zoom changed with no added pan: the
 * flow-space point under the cursor, read back through xyflow's own
 * transform (never a board's DOM), must be the same before and after. A
 * plain pan would move that point; an anchored zoom will not.
 */
async function expectAnchoredZoom(
  page: Page,
  cursor: { readonly x: number; readonly y: number },
): Promise<void> {
  const zoomReadout = page.getByRole("button", { name: /, zoom$/ });
  const before = await zoomReadout.textContent();
  const paneBox = await page
    .getByRole("application", { name: "Canvas workspace" })
    .boundingBox();
  if (paneBox === null) throw new Error("the canvas pane has no box");
  const local = { x: cursor.x - paneBox.x, y: cursor.y - paneBox.y };

  const before1 = readViewportTransform(await viewportTransform(page));
  const flowPointAtCursor = {
    x: (local.x - before1.x) / before1.scale,
    y: (local.y - before1.y) / before1.scale,
  };

  await page.mouse.move(cursor.x, cursor.y);
  await page.keyboard.down("Control");
  try {
    await page.mouse.wheel(0, -240);
  } finally {
    await page.keyboard.up("Control");
  }
  // The readout follows the gesture, so it marks the gesture's start; the settle is React Flow having the zoom.
  await expect(zoomReadout).not.toHaveText(before ?? "");
  await waitForSettle(page);
  const after1 = readViewportTransform(await viewportTransform(page));
  expect(after1.scale).not.toBeCloseTo(before1.scale, 3);
  const flowPointAfter = {
    x: (local.x - after1.x) / after1.scale,
    y: (local.y - after1.y) / after1.scale,
  };
  // In flow units now (not screen pixels): the same content point should
  // still sit under the cursor, within a fraction of a flow unit.
  expect(Math.abs(flowPointAfter.x - flowPointAtCursor.x)).toBeLessThan(1);
  expect(Math.abs(flowPointAfter.y - flowPointAtCursor.y)).toBeLessThan(1);
}

test.describe("ctrl-wheel zoom", () => {
  test("zooms the pane about the cursor without an added pan, over empty canvas", async ({
    page,
  }) => {
    await open(page);
    const paneBox = await page
      .getByRole("application", { name: "Canvas workspace" })
      .boundingBox();
    if (paneBox === null) throw new Error("the canvas pane has no box");
    // Below both boards (y 0..420 at the initial 0.6 zoom): empty canvas.
    await expectAnchoredZoom(page, {
      x: paneBox.x + 80,
      y: paneBox.y + paneBox.height - 40,
    });
  });

  test("zooms the pane about the cursor without an added pan, over a played board's own wheel handler", async ({
    page,
  }) => {
    // Once a board is playing, the edit shield that would otherwise catch
    // the wheel at the parent level is gone: the gesture reaches the
    // board's OWN sandboxed document, which forwards it back up through
    // `traycer/canvas/zoom`, and canvas-frame.tsx re-maps its iframe-local
    // coordinates into page coordinates before the editor applies the same
    // anchored-zoom math. This is the one path the empty-canvas case above
    // never exercises. Starting play moves no camera, and both boards are in
    // view at the initial viewport, so A's box is readable right away.
    await open(page);
    await page.getByRole("button", { name: "Play A on canvas" }).click();
    await expect(
      page.getByRole("button", { name: "Stop A (Escape)" }),
    ).toBeVisible();

    const iframeBox = await page.locator('iframe[title="A"]').boundingBox();
    if (iframeBox === null) throw new Error("board A has no box");
    await expectAnchoredZoom(page, {
      x: iframeBox.x + iframeBox.width / 2,
      y: iframeBox.y + iframeBox.height / 2,
    });
  });
});

test.describe("the stage around a zoom gesture", () => {
  test("keeps the dot grid and fill on the whole stage while a zoom-out scales the boards", async ({
    page,
  }) => {
    await open(page);
    // The wheel events come from the page, one per frame, so the boxes are
    // read while the gesture is still held. Real input would let the
    // gesture's redraw land between the wheel and the read on a loaded runner.
    const held = await page.evaluate(async () => {
      const flow = document.querySelector('[aria-label="Canvas workspace"]');
      const grid = document.querySelector('[data-testid="canvas-dot-grid"]');
      if (flow === null || grid === null)
        throw new Error("the canvas is not mounted");
      const box = (element: Element) => {
        const rect = element.getBoundingClientRect();
        return {
          x: rect.x,
          y: rect.y,
          width: rect.width,
          height: rect.height,
        };
      };
      const pane = document.querySelector(".react-flow__pane");
      if (pane === null) throw new Error("the canvas has no pane");
      const flowBox = box(flow);
      const before = { pane: box(pane), grid: box(grid) };
      for (let frame = 0; frame < 4; frame += 1) {
        flow.dispatchEvent(
          new WheelEvent("wheel", {
            deltaY: 120,
            ctrlKey: true,
            clientX: flowBox.x + 300,
            clientY: flowBox.y + 200,
            bubbles: true,
            cancelable: true,
          }),
        );
        await new Promise((resolve) => requestAnimationFrame(resolve));
      }
      return { before, during: { pane: box(pane), grid: box(grid) } };
    });

    // The gesture is scaling the boards, through React Flow's pane...
    expect(held.during.pane.width).toBeLessThan(held.before.pane.width * 0.8);
    // ...and the backdrop still covers exactly what it covered: React Flow's
    // own box is never transformed, so no edge of anything shrinking shows
    // against the stage.
    for (const side of ["x", "y", "width", "height"] as const)
      expect(
        Math.abs(held.during.grid[side] - held.before.grid[side]),
      ).toBeLessThan(0.5);
  });

  test("stays where it is when a board scrolls its own content into view", async ({
    page,
  }) => {
    await open(page);
    const zoomReadout = page.getByRole("button", { name: /, zoom$/ });
    const zoomBefore = await zoomReadout.textContent();
    const paneBox = await page
      .getByRole("application", { name: "Canvas workspace" })
      .boundingBox();
    if (paneBox === null) throw new Error("the canvas pane has no box");
    // Zoom in about the left edge until board B runs past the right one:
    // only then is there anywhere the canvas could be scrolled to.
    await page.mouse.move(paneBox.x + 80, paneBox.y + paneBox.height - 40);
    await page.keyboard.down("Control");
    try {
      await page.mouse.wheel(0, -240);
    } finally {
      await page.keyboard.up("Control");
    }
    await expect(zoomReadout).not.toHaveText(zoomBefore ?? "");
    await waitForSettle(page);
    await nextFrames(page, 2);
    const boardA = page.locator('iframe[title="A"]');
    const boardB = page.locator('iframe[title="B"]');
    const before = await boardA.boundingBox();
    const boxB = await boardB.boundingBox();
    if (before === null || boxB === null) throw new Error("a board has no box");
    expect(boxB.x + boxB.width).toBeGreaterThan(paneBox.x + paneBox.width);

    // A page revealing something of its own asks every scrollable ancestor
    // to scroll, the app's included.
    await board(page, "B")
      .locator("body")
      .evaluate((body) => {
        const far = document.createElement("div");
        far.style.cssText =
          "position:absolute;right:0;bottom:0;width:8px;height:8px";
        body.append(far);
        far.scrollIntoView();
      });
    await nextFrames(page, 2);

    expect(await boardA.boundingBox()).toEqual(before);
  });
});

interface StageSample {
  /** The pane still carries the gesture's stretch. */
  readonly held: boolean;
  /** What the reader sees: the pane's stretch over React Flow's own zoom. */
  readonly seenZoom: number;
  readonly headerHeight: number;
  /** The header's width as a fraction of its board's width on screen. */
  readonly headerWidthOverBoard: number;
  /** The dot pattern's scale: the on-screen gap between dots over 20. */
  readonly dotScale: number;
  readonly readout: string | null;
  /** The canvas-point pin and board A's corner, as the reader sees them. */
  readonly pin: {
    width: number;
    height: number;
    right: number;
    top: number;
    shown: boolean;
  } | null;
  readonly boardA: { x: number; y: number };
}
interface SampleWindow extends Window {
  __sampleStage?: () => StageSample;
}

/** Puts the sampler in the page, so a read lands in the same task as the
 *  gesture it measures. A read from the test process would race the commit. */
async function installStageSampler(page: Page): Promise<void> {
  await page.evaluate(() => {
    const samplePin = (): StageSample["pin"] => {
      const element = document.querySelector(
        '[data-slot="canvas-point-pins"] [data-comment-pin]',
      );
      if (element === null) return null;
      const box = element.getBoundingClientRect();
      return {
        width: box.width,
        height: box.height,
        right: box.right,
        top: box.top,
        // A pin cut off by a clip is not what the reader hit-tests as the pin.
        shown: element.contains(
          document.elementFromPoint(
            box.x + box.width / 2,
            box.y + box.height / 2,
          ),
        ),
      };
    };
    (window as SampleWindow).__sampleStage = () => {
      const pane = document.querySelector<HTMLElement>(".react-flow__pane");
      const drawn = document.querySelector<HTMLElement>(
        ".react-flow__viewport",
      );
      const header = document.querySelector("[data-canvas-board-handle]");
      const board = header
        ?.closest(".react-flow__node")
        ?.querySelector("iframe");
      const pattern = document.querySelector(
        '[data-testid="canvas-dot-grid"] pattern',
      );
      const readout = document.querySelector('button[aria-label$=", zoom"]');
      if (
        pane === null ||
        drawn === null ||
        !header ||
        !board ||
        pattern === null
      )
        throw new Error("the canvas is not mounted");
      const dotScale = /scale\(([^)]+)\)/.exec(
        pattern.getAttribute("patternTransform") ?? "",
      );
      const headerBox = header.getBoundingClientRect();
      const boardA = document
        .querySelector('iframe[title="A"]')
        ?.getBoundingClientRect();
      if (boardA === undefined) throw new Error("board A is not mounted");
      return {
        pin: samplePin(),
        boardA: { x: boardA.x, y: boardA.y },
        held: pane.style.transform.includes("scale("),
        seenZoom:
          new DOMMatrix(pane.style.transform).a *
          new DOMMatrix(drawn.style.transform).a,
        headerHeight: headerBox.height,
        headerWidthOverBoard:
          headerBox.width / board.getBoundingClientRect().width,
        dotScale: Number.parseFloat(dotScale?.[1] ?? "NaN"),
        readout: readout?.getAttribute("aria-label") ?? null,
      };
    };
  });
}

function sampleStage(page: Page): Promise<StageSample> {
  return page.evaluate(() => {
    const sample = (window as SampleWindow).__sampleStage;
    if (sample === undefined) throw new Error("the sampler is not installed");
    return sample();
  });
}

/** Wheel events from the page, one per frame, then a sample while still held. */
function sampleDuringWheelZoom(
  page: Page,
  deltaY: number,
): Promise<StageSample> {
  return page.evaluate(async (wheelDelta) => {
    const sample = (window as SampleWindow).__sampleStage;
    const flow = document.querySelector('[aria-label="Canvas workspace"]');
    if (sample === undefined || flow === null)
      throw new Error("the canvas is not mounted");
    const flowBox = flow.getBoundingClientRect();
    for (let frame = 0; frame < 4; frame += 1) {
      flow.dispatchEvent(
        new WheelEvent("wheel", {
          deltaY: wheelDelta,
          ctrlKey: true,
          clientX: flowBox.x + 300,
          clientY: flowBox.y + 200,
          bubbles: true,
          cancelable: true,
        }),
      );
      await new Promise((resolve) => requestAnimationFrame(resolve));
    }
    return sample();
  }, deltaY);
}

/** React Flow has the zoom once the pane no longer carries the stretch. */
async function waitForSettle(page: Page): Promise<void> {
  await page.waitForFunction(
    () =>
      document.querySelector<HTMLElement>(".react-flow__pane")?.style
        .transform === "",
  );
}

/** What the header, the dots and the readout show for a zoom the reader sees:
 *  the same as at rest, whether or not the boards have been redrawn yet. */
function expectSeenZoomShown(mid: StageSample, settled: StageSample): void {
  expect(mid.held).toBe(true);
  expect(settled.held).toBe(false);
  // The gesture really moved the seen zoom, and the settle lands on it.
  expect(mid.seenZoom).not.toBeCloseTo(0.6, 2);
  expect(settled.seenZoom).toBeCloseTo(mid.seenZoom, 3);
  // 36px at rest, shrinking with the zoom only under its 100-canvas-px cap.
  expect(mid.headerHeight).toBeCloseTo(Math.min(36, 100 * mid.seenZoom), 1);
  // No snap at the settle.
  expect(mid.headerHeight).toBeCloseTo(settled.headerHeight, 1);
  expect(mid.headerWidthOverBoard).toBeCloseTo(settled.headerWidthOverBoard, 2);
  expect(mid.dotScale).toBeCloseTo(mid.seenZoom, 3);
  expect(mid.readout).toBe(`${Math.round(mid.seenZoom * 100)}%, zoom`);
}

test.describe("what a zoom gesture keeps and moves while the boards are a stretched picture", () => {
  test("a canvas-point pin at the stage edge keeps its size and its anchor through a zoom-out", async ({
    page,
  }) => {
    await open(page);
    await page.evaluate(() =>
      (window as ProbeWindow).__playProbe?.addPointThread(),
    );
    await commentsToggle(page).click();
    await installStageSampler(page);
    const atRest = await sampleStage(page);
    const mid = await sampleDuringWheelZoom(page, 120);
    expect(mid.held).toBe(true);
    if (atRest.pin === null || mid.pin === null)
      throw new Error("the canvas-point pin is not shown");
    // The point the fixture pins its thread to, in canvas units (`THREAD_POINT`).
    const anchorOf = (sample: StageSample) => ({
      x: sample.boardA.x + 2200 * sample.seenZoom,
      y: sample.boardA.y + 1187 * sample.seenZoom,
    });
    // Its top-right corner is on the point, at rest and mid-gesture alike.
    expect(atRest.pin.right).toBeCloseTo(anchorOf(atRest).x, 0);
    expect(atRest.pin.top).toBeCloseTo(anchorOf(atRest).y, 0);
    expect(mid.pin.right).toBeCloseTo(anchorOf(mid).x, 0);
    expect(mid.pin.top).toBeCloseTo(anchorOf(mid).y, 0);
    // The zoom took the pin's point a long way from where it was.
    expect(anchorOf(mid).x).toBeLessThan(anchorOf(atRest).x - 200);
    // At the stage's edge, inside the shrinking layer: a clip there would cut it off.
    expect(mid.pin.shown).toBe(true);
    expect(mid.pin.width).toBeCloseTo(atRest.pin.width, 1);
    expect(mid.pin.height).toBeCloseTo(atRest.pin.height, 1);
  });

  for (const [direction, deltaY] of [
    ["out", 120],
    ["in", -120],
  ] as const) {
    test(`a ctrl-wheel zoom ${direction} keeps the header's size and moves the dots and the readout`, async ({
      page,
    }) => {
      await open(page);
      await installStageSampler(page);
      const mid = await sampleDuringWheelZoom(page, deltaY);
      await waitForSettle(page);
      expectSeenZoomShown(mid, await sampleStage(page));
    });
  }
});

test.describe("a two-finger pinch on the canvas", () => {
  // d3-zoom binds its touch listeners only on a touch-capable page.
  test.use({ hasTouch: true });

  test("scales the drawn canvas while the fingers are down, and gives React Flow the zoom once they are quiet", async ({
    page,
  }) => {
    await open(page);
    const pane = page.getByRole("application", { name: "Canvas workspace" });
    const paneBox = await pane.boundingBox();
    if (paneBox === null) throw new Error("the canvas pane has no box");
    const viewport = page.locator(".react-flow__viewport");
    // React Flow's pane, which holds the boards, is what the pinch scales.
    const zoomLayer = page.locator(".react-flow__pane");
    const viewportScale = (): Promise<number> =>
      viewport.evaluate((element) => new DOMMatrix(element.style.transform).a);
    const layerTransform = (): Promise<string> =>
      zoomLayer.evaluate((element) => element.style.transform);

    const viewportBefore = await viewport.evaluate(
      (element) => element.style.transform,
    );
    const scaleBefore = await viewportScale();
    // Each time the layer is drawn, the page notes what React Flow had drawn
    // under it. A read from here instead would race the quiet that ends the
    // gesture: on a loaded runner the zoom can be drawn before the read lands.
    const layerPaints = await page.evaluateHandle(() => {
      const layer = document.querySelector<HTMLElement>(".react-flow__pane");
      const drawn = document.querySelector<HTMLElement>(
        ".react-flow__viewport",
      );
      if (layer === null || drawn === null)
        throw new Error("the canvas has no zoom layer");
      const paints: { layer: string; viewport: string }[] = [];
      new MutationObserver(() =>
        paints.push({
          layer: layer.style.transform,
          viewport: drawn.style.transform,
        }),
      ).observe(layer, { attributes: true, attributeFilter: ["style"] });
      return paints;
    });
    const firstScaledPaint = async (): Promise<string | null> =>
      (await layerPaints.jsonValue()).find((paint) =>
        paint.layer.includes("scale("),
      )?.viewport ?? null;

    // Empty canvas below both boards.
    const centre = { x: paneBox.x + 240, y: paneBox.y + paneBox.height - 60 };
    const startHalfGap = 40;
    const endHalfGap = 100;
    const steps = 8;
    const touches = (halfGap: number) => [
      { x: centre.x - halfGap, y: centre.y, id: 1 },
      { x: centre.x + halfGap, y: centre.y, id: 2 },
    ];
    const cdp = await page.context().newCDPSession(page);
    await cdp.send("Input.dispatchTouchEvent", {
      type: "touchStart",
      touchPoints: touches(startHalfGap),
    });
    for (let step = 1; step <= steps; step += 1) {
      await cdp.send("Input.dispatchTouchEvent", {
        type: "touchMove",
        touchPoints: touches(
          startHalfGap + ((endHalfGap - startHalfGap) * step) / steps,
        ),
      });
      await nextFrames(page, 1);
    }

    // The pinch was drawn by scaling the pane, over the viewport React Flow
    // already had: it had been handed nothing new.
    await expect.poll(firstScaledPaint).toBe(viewportBefore);

    await cdp.send("Input.dispatchTouchEvent", {
      type: "touchEnd",
      touchPoints: [],
    });
    await expect.poll(layerTransform).toBe("");
    const grewBy = (await viewportScale()) / scaleBefore;
    expect(grewBy).toBeGreaterThan((endHalfGap / startHalfGap) * 0.9);
    expect(grewBy).toBeLessThan((endHalfGap / startHalfGap) * 1.1);
  });

  test("a pinch keeps the header's size and moves the dots and the readout while the fingers are down", async ({
    page,
  }) => {
    await open(page);
    await installStageSampler(page);
    // The page samples each time the readout changes, which is after the
    // zoom has reached the pane: a read from here would race the quiet that
    // ends the gesture.
    const samples = await page.evaluateHandle(() => {
      const sample = (window as SampleWindow).__sampleStage;
      const readout = document.querySelector('button[aria-label$=", zoom"]');
      if (sample === undefined || readout === null)
        throw new Error("the canvas is not mounted");
      const taken: StageSample[] = [];
      new MutationObserver(() => taken.push(sample())).observe(readout, {
        attributes: true,
        attributeFilter: ["aria-label"],
      });
      return taken;
    });
    const paneBox = await page
      .getByRole("application", { name: "Canvas workspace" })
      .boundingBox();
    if (paneBox === null) throw new Error("the canvas pane has no box");
    const centre = { x: paneBox.x + 240, y: paneBox.y + paneBox.height - 60 };
    const touches = (halfGap: number) => [
      { x: centre.x - halfGap, y: centre.y, id: 1 },
      { x: centre.x + halfGap, y: centre.y, id: 2 },
    ];
    const cdp = await page.context().newCDPSession(page);
    await cdp.send("Input.dispatchTouchEvent", {
      type: "touchStart",
      touchPoints: touches(100),
    });
    // Fingers closing: a zoom-out, far enough to pass the header's cap.
    for (let step = 1; step <= 8; step += 1) {
      await cdp.send("Input.dispatchTouchEvent", {
        type: "touchMove",
        touchPoints: touches(100 - step * 8),
      });
      await nextFrames(page, 1);
    }
    await cdp.send("Input.dispatchTouchEvent", {
      type: "touchEnd",
      touchPoints: [],
    });
    await waitForSettle(page);
    const mid = (await samples.jsonValue()).findLast((sample) => sample.held);
    if (mid === undefined)
      throw new Error("no readout change was seen while the pinch was held");
    expectSeenZoomShown(mid, await sampleStage(page));
  });

  // React Flow measures each finger against its own box, so a pinch that
  // shifts that box misplaces every following move: the canvas zig-zags and
  // drifts off the point between the fingers while the scale stays right.
  test("keeps the canvas point between the fingers under them on every move", async ({
    page,
  }) => {
    await open(page);
    const flow = page.getByRole("application", { name: "Canvas workspace" });
    const boardA = page.locator('iframe[title="A"]');
    const flowBefore = await flow.boundingBox();
    if (flowBefore === null) throw new Error("the canvas has no box");

    // Far from the canvas's top-left corner: a finger measured against a
    // shifted box lands further off the further it is from that corner.
    const startMid = {
      x: flowBefore.x + 700,
      y: flowBefore.y + flowBefore.height - 120,
    };
    const startHalfGap = 40;
    const endHalfGap = 100;
    const steps = 8;
    // The midpoint drifts as the fingers spread, as it does in a hand.
    const drift = { x: 4, y: -3 };
    const cdp = await page.context().newCDPSession(page);
    const touchesAt = (step: number) => {
      const mid = {
        x: startMid.x + drift.x * step,
        y: startMid.y + drift.y * step,
      };
      const halfGap =
        startHalfGap + ((endHalfGap - startHalfGap) * step) / steps;
      return {
        mid,
        gap: 2 * halfGap,
        touchPoints: [
          { x: mid.x - halfGap, y: mid.y, id: 1 },
          { x: mid.x + halfGap, y: mid.y, id: 2 },
        ],
      };
    };

    const start = touchesAt(0);
    await cdp.send("Input.dispatchTouchEvent", {
      type: "touchStart",
      touchPoints: start.touchPoints,
    });
    const boxBefore = await boardA.boundingBox();
    if (boxBefore === null) throw new Error("board A has no box");
    try {
      for (let step = 1; step <= steps; step += 1) {
        const now = touchesAt(step);
        await cdp.send("Input.dispatchTouchEvent", {
          type: "touchMove",
          touchPoints: now.touchPoints,
        });

        // Zooming about the fingers: the canvas point that was under the
        // starting midpoint is under the current one. React draws a move in
        // a task of its own, which can miss the next frame, so the board is
        // given time. The fingers rest meanwhile: a board drawn in the wrong
        // place stays there.
        const ratio = now.gap / start.gap;
        await expect(async () => {
          const box = await boardA.boundingBox();
          if (box === null) throw new Error("board A has no box");
          expect(box.x).toBeCloseTo(
            now.mid.x + (boxBefore.x - start.mid.x) * ratio,
            0,
          );
          expect(box.y).toBeCloseTo(
            now.mid.y + (boxBefore.y - start.mid.y) * ratio,
            0,
          );
        }).toPass({ intervals: [16, 16, 50, 100], timeout: 2000 });
        // The box React Flow measures the fingers against stays put.
        expect(await flow.boundingBox()).toEqual(flowBefore);
      }
    } finally {
      await cdp.send("Input.dispatchTouchEvent", {
        type: "touchEnd",
        touchPoints: [],
      });
    }
  });

  // Fingers that rest or lift hand React Flow the zoom, and React hands it
  // back a little later. Fingers that move on in between must not be taken
  // back to it, or the pinch carries on from there and slips off the canvas
  // point.
  for (const lifted of [false, true]) {
    test(`keeps the canvas point between fingers that ${lifted ? "pinch again" : "move on"} while their zoom is being drawn`, async ({
      page,
    }) => {
      await open(page);
      const boardA = page.locator('iframe[title="A"]');
      const boxBefore = await boardA.boundingBox();
      if (boxBefore === null) throw new Error("board A has no box");
      const start = await installFingers(page);
      await page.evaluate(async (lift) => {
        const send = (window as FingersWindow).__sendFingers;
        if (send === undefined)
          throw new Error("the fingers are not installed");
        send("touchstart", 0, 40);
        // Moves on right as the timer that hands the zoom over has run. It is
        // the first with a wait among those the gesture sets, at once or from
        // the end that React Flow reports a task later.
        await new Promise<void>((movedOn) => {
          const setTimer = window.setTimeout;
          let handedOver = false;
          const watchTimers = (run: () => void): void => {
            window.setTimeout = ((
              handler: () => void,
              wait: number | undefined,
            ) =>
              setTimer(() => {
                if (!wait) {
                  watchTimers(handler);
                  return;
                }
                handler();
                if (handedOver) return;
                handedOver = true;
                if (lift) send("touchstart", 0, 40);
                send("touchmove", 0, 60);
                movedOn();
              }, wait)) as typeof window.setTimeout;
            try {
              run();
            } finally {
              window.setTimeout = setTimer;
            }
          };
          watchTimers(() => {
            send("touchmove", 0, 50);
            if (lift) send("touchend", 0, 50);
          });
        });
        // React catches up before the last move.
        for (let frame = 0; frame < 4; frame += 1)
          await new Promise((next) => requestAnimationFrame(next));
        send("touchmove", 12, 80);
        send("touchend", 12, 80);
      }, lifted);

      // The last pinch doubled the zoom and went 12px to the right; lifted
      // fingers had already zoomed by a quarter before it.
      const ratio = lifted ? 2.5 : 2;
      await expect(async () => {
        const box = await boardA.boundingBox();
        if (box === null) throw new Error("board A has no box");
        expect(box.x).toBeCloseTo(
          start.x + 12 + (boxBefore.x - start.x) * ratio,
          0,
        );
        expect(box.y).toBeCloseTo(start.y + (boxBefore.y - start.y) * ratio, 0);
      }).toPass({ intervals: [50, 100], timeout: 2000 });
    });
  }

  // Both page switches leave right behind a pinch that is still on the layer.
  // The first pinch passes through the coordinates the new page opens at; for
  // the second, React Flow has those drawn already.
  for (const [when, panned] of [
    ["the pinch before it passed through that view", 30],
    ["the pinch before it began at that view", 0],
  ] as const) {
    test(`opens a new page at its own view when ${when}`, async ({ page }) => {
      await open(page);
      const viewport = page.locator(".react-flow__viewport");
      const drawn = () => viewport.evaluate((el) => el.style.transform);
      const opening = await drawn();
      const middle = await installFingers(page);
      if (panned !== 0) {
        await page.mouse.move(middle.x, middle.y);
        await page.mouse.wheel(panned, 0);
        await expect.poll(drawn).not.toBe(opening);
      }
      await page.getByRole("button", { name: "Pages", exact: true }).click();
      const newPage = page.getByRole("button", { name: "New page" });
      await newPage.evaluate((button, back) => {
        const send = (window as FingersWindow).__sendFingers;
        if (send === undefined)
          throw new Error("the fingers are not installed");
        send("touchstart", 0, 60);
        send("touchmove", 0, 90);
        send("touchmove", back, 60);
        send("touchmove", back, 120);
        send("touchend", back, 120);
        (button as HTMLElement).click();
      }, panned);
      await expect(page.locator('iframe[title="A"]')).toHaveCount(0);
      await waitForSettle(page);
      // Lifting the fingers reports the pinch once more, a task later.
      await nextFrames(page, 4);
      // A new page opens at the view this canvas opened with.
      expect(await drawn()).toBe(opening);
      // The next gesture starts from there too.
      await page.evaluate(() => {
        const send = (window as FingersWindow).__sendFingers;
        send?.("touchstart", 0, 60);
        send?.("touchmove", 10, 60);
        send?.("touchend", 10, 60);
      });
      const place = (transform: string) =>
        page.evaluate((value) => {
          const { a, e, f } = new DOMMatrix(value);
          return { zoom: a, x: Math.round(e), y: Math.round(f) };
        }, transform);
      const { zoom, x, y } = await place(opening);
      await expect
        .poll(async () => place(await drawn()))
        .toEqual({ zoom, x: x + 10, y });
    });
  }
});

type FingersWindow = Window & {
  __sendFingers?: (type: string, right: number, halfGap: number) => void;
};

/**
 * Lets the page put two fingers on empty canvas itself, for moves that have to
 * land at a moment touches sent from out here cannot be timed to. Returns the
 * point between the fingers.
 */
async function installFingers(page: Page): Promise<{ x: number; y: number }> {
  const flow = await page
    .getByRole("application", { name: "Canvas workspace" })
    .boundingBox();
  if (flow === null) throw new Error("the canvas has no box");
  const middle = { x: flow.x + 500, y: flow.y + flow.height - 120 };
  await page.evaluate((at) => {
    const pane = document.querySelector(".react-flow__pane");
    if (pane === null) throw new Error("the canvas is not mounted");
    (window as FingersWindow).__sendFingers = (type, right, halfGap) => {
      const fingers = [-halfGap, halfGap].map(
        (offset, index) =>
          new Touch({
            identifier: index + 1,
            target: pane,
            clientX: at.x + right + offset,
            clientY: at.y,
          }),
      );
      pane.dispatchEvent(
        new TouchEvent(type, {
          bubbles: true,
          cancelable: true,
          touches: type === "touchend" ? [] : fingers,
          changedTouches: fingers,
        }),
      );
    };
  }, middle);
  return middle;
}

// The fixture seeds one element thread on each of boards A and B
// (`data-tid="name"`), a local-homed epic (no cloud verdict needed) with an
// open records lane carrying both threads, and a negotiated
// `epic.createCommentThread@1.2` so `useFrameCommentsEnabled` admits the
// toolbar's Comments control.

function commentsToggle(page: Page) {
  return page.getByRole("button", { name: "Comments" });
}
function commentPin(page: Page, number: number) {
  return page.getByRole("button", { name: `Open comment ${number}` });
}
function commentsSidebar(page: Page) {
  return page.getByRole("complementary", { name: "Comments sidebar" });
}
function fullscreenBoardChoice(page: Page) {
  return page.getByRole("button", { name: "Choose board" });
}

/** The part of the canvas a reveal centres in: what the comments list leaves. */
function canvasStage(page: Page) {
  return page.getByRole("application", { name: "Canvas workspace" });
}

function draftAnchor(page: Page): Promise<unknown> {
  return page.evaluate(
    () => (window as ProbeWindow).__playProbe?.draftAnchor() ?? null,
  );
}

async function boxOf(locator: Locator) {
  const box = await locator.boundingBox();
  if (box === null) throw new Error("expected element to be laid out");
  return box;
}

/**
 * Waits for the viewport transform to stay unchanged across five consecutive
 * animation frames, so any 200ms glide (including one triggered on a frame
 * after a resize) has finished before measuring.
 */
async function waitForViewportSteady(page: Page): Promise<void> {
  await page.locator(".react-flow__viewport").evaluate(
    (element) =>
      new Promise<void>((resolve) => {
        let previous = getComputedStyle(element).transform;
        let steady = 0;
        const step = (): void => {
          const current = getComputedStyle(element).transform;
          steady = current === previous ? steady + 1 : 0;
          previous = current;
          if (steady >= 5) {
            resolve();
            return;
          }
          requestAnimationFrame(step);
        };
        requestAnimationFrame(step);
      }),
  );
}

/** How far a board's centre is from the stage's, across. */
async function boardOffCentre(page: Page, title: string): Promise<number> {
  const stageBox = await boxOf(canvasStage(page));
  const boardBox = await boxOf(page.locator(`iframe[title="${title}"]`));
  return Math.abs(
    boardBox.x + boardBox.width / 2 - (stageBox.x + stageBox.width / 2),
  );
}

/** How far a canvas-point pin's spot is from the stage's centre. */
async function pointOffCentre(page: Page, pin: Locator): Promise<number> {
  const stageBox = await boxOf(canvasStage(page));
  const pinBox = await boxOf(pin);
  // A canvas-point pin translates `-translate-x-full` from `(left, top)`, so
  // its top-right corner sits directly on the anchored flow point.
  return Math.max(
    Math.abs(pinBox.x + pinBox.width - (stageBox.x + stageBox.width / 2)),
    Math.abs(pinBox.y - (stageBox.y + stageBox.height / 2)),
  );
}

/**
 * Clicks a pin while the comments list is closed, and waits for the canvas to
 * rest with the pin's target centred beside the open list. The click can move
 * the canvas twice, first to the stage as it was and then to the one the
 * opening list leaves, and the canvas also holds still between the two. A
 * measurement taken there is of the wrong stop, and a press started there can
 * lose its pin before the button is released.
 */
async function clickPinAndWaitForReveal(
  page: Page,
  pin: Locator,
  offCentre: () => Promise<number>,
  limit: number,
): Promise<void> {
  await expect(commentsSidebar(page)).toBeHidden();
  const stageBefore = await boxOf(canvasStage(page));
  await pin.click();
  await expect(commentsSidebar(page)).toBeVisible();
  await expect
    .poll(async () => (await canvasStage(page).boundingBox())?.width ?? 0)
    .toBeLessThan(stageBefore.width);
  await expect(async () => {
    await waitForViewportSteady(page);
    expect(await offCentre()).toBeLessThan(limit);
  }).toPass({ timeout: 10_000 });
}

/**
 * React commits a frame's viewport and schedules passive effects (including
 * xyflow's `useViewportSync`) via MessageChannel from inside that work turn.
 * On a loaded runner BeginMainFrame ticks the next animation frame before
 * that passive-effect macrotask runs; deferring a bounded count of passive
 * flushes planted from inside a scheduler turn behind one animation frame
 * reproduces that order without relying on wall-clock duration.
 */
async function runFramesAheadOfPassiveEffects(page: Page): Promise<void> {
  await page.addInitScript(() => {
    let remainingDeferrals = 0;
    let deferredTurns = 0;
    const probeWindow = window as LaggingSchedulerWindow;
    probeWindow.__lagNextPassiveTurns = (turns: number): void => {
      remainingDeferrals = turns;
    };
    probeWindow.__deferredPassiveTurns = (): number => deferredTurns;
    const OriginalChannel = window.MessageChannel;
    class LaggingPassiveChannel extends OriginalChannel {
      constructor() {
        super();
        let inSchedulerTurn = false;
        let deferNext = false;
        const postToPort2 = this.port2.postMessage.bind(this.port2);
        this.port2.postMessage = (message: unknown): void => {
          if (inSchedulerTurn && remainingDeferrals > 0) {
            remainingDeferrals -= 1;
            deferNext = true;
          }
          postToPort2(message);
        };
        const descriptor = Object.getOwnPropertyDescriptor(
          MessagePort.prototype,
          "onmessage",
        );
        if (descriptor?.set !== undefined) {
          const port1 = this.port1;
          const setOnMessage = descriptor.set.bind(port1);
          let currentHandler:
            | ((this: MessagePort, ev: MessageEvent) => void)
            | null = null;
          Object.defineProperty(port1, "onmessage", {
            configurable: true,
            get() {
              return currentHandler;
            },
            set(fn: ((this: MessagePort, ev: MessageEvent) => void) | null) {
              currentHandler = fn;
              if (fn === null) {
                setOnMessage(null);
                return;
              }
              setOnMessage((ev: MessageEvent) => {
                const run = (): void => {
                  inSchedulerTurn = true;
                  try {
                    fn.call(port1, ev);
                  } finally {
                    inSchedulerTurn = false;
                  }
                };
                if (deferNext) {
                  deferNext = false;
                  deferredTurns += 1;
                  window.requestAnimationFrame(() => {
                    window.setTimeout(run, 0);
                  });
                  return;
                }
                run();
              });
            },
          });
        }
      }
    }
    window.MessageChannel = LaggingPassiveChannel;
  });
}

test.describe("comments mode and the shared sidebar", () => {
  // CanvasFullscreen renders `events.renderToolbarControls()` in its own
  // header, so the Comments toggle (`CanvasCommentsControl`) is reachable
  // both in edit mode and in fullscreen - the toggle and the pin/mode state
  // it drives are the same regardless of which surface the toggle is
  // clicked from. The shared sidebar is the app's rail panel, a SIBLING of
  // the canvas tile (the fixture mounts it as the app's left panel does), so
  // it stays visible while a board is fullscreen; a pin click brings it
  // forward through the left-panel store (`useActivateCommentThread`).
  test("comments mode shows the pin without touching the playing board", async ({
    page,
  }) => {
    await open(page);
    await page.getByRole("button", { name: "Play A on canvas" }).click();
    await expect(
      page.getByRole("button", { name: "Stop A (Escape)" }),
    ).toBeVisible();

    // Comment mode wins the pointer over the playing board, but never clears
    // play itself: the pin appears while A's stop control stays.
    await commentsToggle(page).click();
    await expect(commentsToggle(page)).toHaveAttribute("aria-pressed", "true");
    await expect(commentPin(page, 1)).toBeVisible();
    await expect(
      page.getByRole("button", { name: "Stop A (Escape)" }),
    ).toBeVisible();

    // Comments off: the pin goes; play was untouched throughout.
    await commentsToggle(page).click();
    await expect(commentsToggle(page)).toHaveAttribute("aria-pressed", "false");
    await expect(commentPin(page, 1)).toHaveCount(0);
    await expect(
      page.getByRole("button", { name: "Stop A (Escape)" }),
    ).toBeVisible();

    // A trip through fullscreen (its own play surface, orthogonal to the
    // in-place state) and back leaves the playing board exactly as it was.
    await page.getByRole("button", { name: "Play A fullscreen" }).click();
    await expect(canvasSurface(page)).toHaveAttribute(
      "data-canvas-fullscreen",
      "true",
    );
    await page.getByRole("button", { name: "Back to canvas" }).click();
    await expect(canvasSurface(page)).not.toHaveAttribute(
      "data-canvas-fullscreen",
      "true",
    );
    await expect(
      page.getByRole("button", { name: "Stop A (Escape)" }),
    ).toBeVisible();
  });

  test("the sidebar is reachable in fullscreen, and picking the other board's thread switches it without reloading either", async ({
    page,
  }) => {
    await open(page);
    const tokenA = await tokenOf(page, "A");
    const tokenB = await tokenOf(page, "B");

    await page.getByRole("button", { name: "Play A fullscreen" }).click();
    await expect(canvasSurface(page)).toHaveAttribute(
      "data-canvas-fullscreen",
      "true",
    );
    await expect(fullscreenBoardChoice(page)).toHaveText("A");

    // The toggle itself - not just the sidebar it feeds - is reachable from
    // fullscreen's own header (`CanvasFullscreen` renders the same
    // `renderToolbarControls()` the edit toolbar does).
    await expect(commentPin(page, 1)).toHaveCount(0);
    await commentsToggle(page).click();
    await expect(commentPin(page, 1)).toBeVisible();

    await commentPin(page, 1).click();
    await expect(commentsSidebar(page)).toBeVisible();

    // The sidebar lists every thread regardless of which board is on
    // screen; B's pin is off-screen while A fills the fullscreen viewport,
    // so its card in the sidebar - not its pin - is what picks it. A's card
    // is already expanded (it is the active thread), so B's is the second,
    // still-collapsed toggle.
    await commentsSidebar(page)
      .locator('[data-slot="comment-thread-toggle"]')
      .nth(1)
      .click();

    await expect(fullscreenBoardChoice(page)).toHaveText("B");
    // The sidebar survives the board switch it just drove.
    await expect(commentsSidebar(page)).toBeVisible();
    expect(await tokenOf(page, "A")).toBe(tokenA);
    expect(await tokenOf(page, "B")).toBe(tokenB);
  });
});

test.describe("comment pins without comment mode", () => {
  // A pin is the only sign that feedback is there, so the canvas shows them
  // always; a board being tried out hides its own until comment mode is on,
  // since they would cover it.
  test("the canvas shows every board's pins with comment mode off, and Escape keeps them", async ({
    page,
  }) => {
    await open(page);

    await expect(commentsToggle(page)).toHaveAttribute("aria-pressed", "false");
    await expect(commentPin(page, 1)).toBeVisible();
    await expect(commentPin(page, 2)).toBeVisible();

    await canvasSurface(page).focus();
    await page.keyboard.press("Escape");
    await expect(commentPin(page, 1)).toBeVisible();
    await expect(commentPin(page, 2)).toBeVisible();
  });

  test("a board playing in place hides its own pins, not the other board's", async ({
    page,
  }) => {
    await open(page);

    await page.getByRole("button", { name: "Play A on canvas" }).click();
    await expect(
      page.getByRole("button", { name: "Stop A (Escape)" }),
    ).toBeVisible();
    await expect(commentPin(page, 1)).toHaveCount(0);
    await expect(commentPin(page, 2)).toBeVisible();

    await page.getByRole("button", { name: "Stop A (Escape)" }).click();
    await expect(commentPin(page, 1)).toBeVisible();
  });

  test("board full view hides the pins and counts the board's open threads on Comments, until comment mode is on", async ({
    page,
  }) => {
    await open(page);
    await page.getByRole("button", { name: "Play A fullscreen" }).click();
    await expect(fullscreenBoardChoice(page)).toHaveText("A");

    await expect(commentPin(page, 1)).toHaveCount(0);
    const counted = page.getByRole("button", { name: "Comments, 1 open" });
    await expect(counted).toBeVisible();
    await expect(counted).toContainText("1");

    await counted.click();
    await expect(commentsToggle(page)).toHaveAttribute("aria-pressed", "true");
    await expect(commentPin(page, 1)).toBeVisible();
    await expect(commentsToggle(page)).not.toContainText("1");

    await commentsToggle(page).click();
    await expect(commentPin(page, 1)).toHaveCount(0);
    await expect(
      page.getByRole("button", { name: "Comments, 1 open" }),
    ).toBeVisible();
  });

  test("a pin clicked on the canvas opens its thread and leaves comment mode off", async ({
    page,
  }) => {
    await open(page);
    await expect(commentsSidebar(page)).toBeHidden();

    await commentPin(page, 2).click();

    await expect(commentsSidebar(page)).toBeVisible();
    await expect(commentsToggle(page)).toHaveAttribute("aria-pressed", "false");
  });
});

test.describe("the comment draft composer", () => {
  async function openArtifactDraft(page: Page): Promise<void> {
    // Focus the canvas and arm comments with its shortcut.
    const pane = page.getByRole("application", { name: "Canvas workspace" });
    const box = await pane.boundingBox();
    if (box === null) throw new Error("the canvas pane has no box");
    await page.mouse.click(box.x + 80, box.y + box.height - 40);
    await page.keyboard.press("c");
    // Empty canvas below both boards (laid out at y 0..420, 0.6 zoom).
    await page.mouse.click(box.x + 80, box.y + box.height - 40);
    await expect(
      page.getByRole("dialog", { name: "New comment" }),
    ).toBeVisible();
  }

  test("Cancel closes the draft and leaves comment mode exactly as it was", async ({
    page,
  }) => {
    await open(page);
    await openArtifactDraft(page);

    await page.getByRole("button", { name: "Cancel" }).click();

    await expect(page.getByRole("dialog", { name: "New comment" })).toHaveCount(
      0,
    );
    await expect(commentsToggle(page)).toHaveAttribute("aria-pressed", "true");
  });

  test("one press of Comments asks once whether to discard typed text, and keeps the box when declined", async ({
    page,
  }) => {
    const questions: string[] = [];
    let accept = false;
    page.on("dialog", (dialog) => {
      questions.push(dialog.message());
      return accept ? dialog.accept() : dialog.dismiss();
    });
    const question = "Discard this comment draft? Unsaved text will be lost.";
    const newComment = page.getByRole("dialog", { name: "New comment" });
    await open(page);
    await openArtifactDraft(page);
    const editor = page.locator('[contenteditable="true"]');
    await editor.fill("a few typed words");

    await commentsToggle(page).click();

    expect(questions).toEqual([question]);
    // A second question would come from the same press, after the first
    // answer, so look again once the page has had its frames.
    await nextFrames(page, 5);
    expect(questions).toEqual([question]);
    await expect(newComment).toBeVisible();
    await expect(editor).toHaveText("a few typed words");
    await expect(commentsToggle(page)).toHaveAttribute("aria-pressed", "true");

    accept = true;
    await commentsToggle(page).click();

    await expect(newComment).toHaveCount(0);
    await expect(commentsToggle(page)).toHaveAttribute("aria-pressed", "false");
    expect(questions).toEqual([question, question]);
  });

  test("posting through the real create call leaves comment mode exactly as it was", async ({
    page,
  }) => {
    await open(page);
    await openArtifactDraft(page);

    // The TipTap editor root is a plain `contenteditable` div with an
    // `aria-label`, not an element with an implicit "textbox" role.
    await page
      .locator('[contenteditable="true"]')
      .fill("A new thread from the composer");
    await page.getByRole("button", { name: "Comment", exact: true }).click();

    await expect(page.getByRole("dialog", { name: "New comment" })).toHaveCount(
      0,
    );
    await expect(commentsToggle(page)).toHaveAttribute("aria-pressed", "true");
  });
});

async function openUnmarkedBoardADraft(
  page: Page,
  text: string,
): Promise<Locator> {
  await commentsToggle(page).click();
  await expect(commentsToggle(page)).toHaveAttribute("aria-pressed", "true");

  const unmarked = await pointOnBoard(page, "A", "#unmarked");
  await page.mouse.click(unmarked.x, unmarked.y);

  const dialog = page.getByRole("dialog", { name: "New comment" });
  await expect(dialog).toBeVisible();
  await dialog.locator('[contenteditable="true"]').fill(text);
  return dialog;
}

test.describe("the outline of the element a comment box is about", () => {
  /** The picked element's outline; the one without a ring follows the mouse. */
  function pickedOutline(page: Page): Locator {
    return page.locator("[data-canvas-selection-outline].ring-1");
  }

  for (const way of ["Escape", "Cancel"] as const) {
    test(`goes with the box discarded by ${way}, and Comments stays on`, async ({
      page,
    }) => {
      const questions: string[] = [];
      page.on("dialog", (dialog) => {
        questions.push(dialog.message());
        return dialog.accept();
      });
      await open(page);
      const box = await openUnmarkedBoardADraft(page, "a few typed words");
      await expect(pickedOutline(page)).toHaveCount(1);

      if (way === "Escape") await page.keyboard.press("Escape");
      else await box.getByRole("button", { name: "Cancel" }).click();

      await expect(box).toHaveCount(0);
      expect(questions).toEqual([
        "Discard this comment draft? Unsaved text will be lost.",
      ]);
      await expect(pickedOutline(page)).toHaveCount(0);
      await expect(commentsToggle(page)).toHaveAttribute(
        "aria-pressed",
        "true",
      );
    });
  }

  test("stays with the element picked while an empty box is open", async ({
    page,
  }) => {
    await open(page);
    const box = await openUnmarkedBoardADraft(page, "");
    await expect(box).toContainText("Unmarked");
    const onB = await pointOnBoard(page, "B", '[data-tid="name"]');
    await page.mouse.click(onB.x, onB.y);

    // Once the box no longer names board A's element, the old one has closed.
    await expect(box).not.toContainText("Unmarked");
    await expect(box).toBeVisible();
    await expect.poll(() => selectionDistanceFrom(page, onB)).toBeLessThan(2);
  });

  test("stays through Comments on and off for an element picked before", async ({
    page,
  }) => {
    await open(page);
    const onA = await pointOnBoard(page, "A", "#unmarked");
    await page.mouse.click(onA.x, onA.y);
    // The picked element's own toolbar, with Comments still off.
    await page.getByRole("button", { name: "Comment", exact: true }).click();
    const box = page.getByRole("dialog", { name: "New comment" });
    // The box takes the keyboard just after it shows. A key pressed on
    // Comments before that can end up in the box.
    await expect(box.locator('[contenteditable="true"]')).toBeFocused();

    // By keyboard: a pointer's press on Comments is a press outside the box,
    // which closes it before the mode is on.
    await commentsToggle(page).press("Enter");
    await expect(commentsToggle(page)).toHaveAttribute("aria-pressed", "true");
    await expect(box).toBeVisible();
    await commentsToggle(page).press("Enter");

    await expect(commentsToggle(page)).toHaveAttribute("aria-pressed", "false");
    await expect(box).toHaveCount(0);
    await expect.poll(() => selectionDistanceFrom(page, onA)).toBeLessThan(2);
  });
});

test.describe("existing pins while a board's text reloads", () => {
  test("existing pins on a board stay visible throughout a first comment's in-place adoption and text reload", async ({
    page,
  }) => {
    await open(page);
    const tokenBefore = await tokenOf(page, "A");
    const existingPin = page.locator('[data-comment-pin="thread-a"]');
    await expect(existingPin).toBeVisible();

    const dialog = await openUnmarkedBoardADraft(
      page,
      "First comment on an unmarked element",
    );

    // Watch every painted frame from before submit until the reloaded text is
    // in: both the gap after `adoptInsertedTid` advances the served hash and
    // the read of the new bytes must keep board A's existing pin on screen.
    await page.evaluate(() => {
      let running = true;
      let frames = 0;
      let missingFrames = 0;
      (window as PinWatcherWindow).__stopPinWatcher = () => {
        running = false;
        return { frames, missingFrames };
      };
      const sample = () => {
        const pin = document.querySelector('[data-comment-pin="thread-a"]');
        const rect = pin?.getBoundingClientRect();
        const visible = rect !== undefined && rect.width > 0 && rect.height > 0;
        frames += 1;
        if (!visible) missingFrames += 1;
        if (running) requestAnimationFrame(sample);
      };
      requestAnimationFrame(sample);
    });

    let watched: PinWatchResult | undefined;
    try {
      await page.evaluate(() =>
        (window as ProbeWindow).__playProbe?.holdBoardReloadRead(),
      );
      await dialog
        .getByRole("button", { name: "Comment", exact: true })
        .click();
      await expect(dialog).toHaveCount(0);

      // Phase 1: `adoptInsertedTid` stamped the id into the live page and moved
      // the served hash ahead, while the host has not reported the new file yet.
      await expect(board(page, "A").locator("#unmarked")).toHaveAttribute(
        "data-tid",
        /.+/,
      );
      await nextFrames(page, 6);

      // Phase 2: the host reports the new file and the board's text read runs
      // while held open so the loading window spans several frames.
      const published = await page.evaluate(() =>
        (window as ProbeWindow).__playProbe?.publishStampedBoardA(),
      );
      expect(published).toBe(true);
      await page.waitForFunction(
        () =>
          (window as ProbeWindow).__playProbe?.isBoardReloadReadHeld() === true,
      );
      await nextFrames(page, 6);

      await page.evaluate(() =>
        (window as ProbeWindow).__playProbe?.releaseBoardReloadRead(),
      );
      await page.waitForFunction(
        () =>
          (window as ProbeWindow).__playProbe?.isBoardReloadReadComplete() ===
          true,
      );
      await expect(
        page.locator('[data-comment-pin="thread-posted"]'),
      ).toBeVisible();
      await nextFrames(page, 2);

      watched = await page.evaluate(() =>
        (window as PinWatcherWindow).__stopPinWatcher?.(),
      );
    } finally {
      await page.evaluate(() => {
        (window as ProbeWindow).__playProbe?.releaseBoardReloadRead();
        (window as PinWatcherWindow).__stopPinWatcher?.();
      });
    }

    if (watched === undefined) throw new Error("pin watcher did not report");
    expect(watched.frames).toBeGreaterThanOrEqual(12);
    expect(
      watched.missingFrames,
      "existing board A pin disappeared while board text reloaded",
    ).toBe(0);
    await expect(existingPin).toBeVisible();
    expect(await tokenOf(page, "A")).toBe(tokenBefore);
  });

  test("a first comment's new pin shows as soon as the comment box closes, before the host reports the new file", async ({
    page,
  }) => {
    await open(page);
    const tokenBefore = await tokenOf(page, "A");
    const existingPin = page.locator('[data-comment-pin="thread-a"]');
    await expect(existingPin).toBeVisible();

    const dialog = await openUnmarkedBoardADraft(
      page,
      "Show this pin before the host reports the file",
    );
    await dialog.getByRole("button", { name: "Comment", exact: true }).click();
    await expect(dialog).toHaveCount(0);

    await expect(board(page, "A").locator("#unmarked")).toHaveAttribute(
      "data-tid",
      /.+/,
    );
    // `publishStampedBoardA` has not been called: the host has not reported the
    // rewritten file yet, so only the locally adopted text carries the new id.
    await expect(
      page.locator('[data-comment-pin="thread-posted"]'),
    ).toBeVisible();
    await expect(existingPin).toBeVisible();
    expect(await tokenOf(page, "A")).toBe(tokenBefore);
  });
});

/**
 * Double-clicks the element of board A that `selector` names, where it is drawn
 * on the scaled canvas: the edit shield over the board takes the pointer, so
 * the press is made at the point rather than on the element.
 */
async function doubleClickOnBoardA(
  page: Page,
  selector: string,
): Promise<void> {
  const frameBox = await page.locator('iframe[title="A"]').boundingBox();
  if (frameBox === null) throw new Error("board A has no box");
  const target = await board(page, "A")
    .locator(selector)
    .evaluate((element) => {
      const rect = element.getBoundingClientRect();
      return {
        x: rect.x + rect.width / 2,
        y: rect.y + rect.height / 2,
        viewportWidth: innerWidth,
      };
    });
  const scale = frameBox.width / target.viewportWidth;
  await page.mouse.dblclick(
    frameBox.x + target.x * scale,
    frameBox.y + target.y * scale,
  );
}

/**
 * Has every board page tell the app's window what its name reads, each time
 * that changes: the window cannot read into a sandboxed page.
 */
async function hearBoardNames(page: Page): Promise<void> {
  await page.addInitScript(() => {
    if (window === window.top) {
      const names = new WeakMap<MessageEventSource, string>();
      (window as NameWatcherWindow).__boardNames = names;
      window.addEventListener("message", (event) => {
        const data: unknown = event.data;
        if (
          event.source !== null &&
          typeof data === "object" &&
          data !== null &&
          "boardName" in data &&
          typeof data.boardName === "string"
        )
          names.set(event.source, data.boardName);
      });
      return;
    }
    const tell = (): void => {
      const name = document.querySelector('[data-tid="name"]');
      if (name !== null)
        window.parent.postMessage({ boardName: name.textContent }, "*");
    };
    new MutationObserver(tell).observe(document, {
      subtree: true,
      childList: true,
      characterData: true,
    });
  });
}

test.describe("a retyped text", () => {
  test("shows at once on the same page, and a board loading again never shows the old one", async ({
    page,
  }) => {
    await hearBoardNames(page);
    await open(page);
    const token = await tokenOf(page, "A");
    const field = page.getByRole("textbox", { name: "Edit element text" });
    const name = board(page, "A").locator('[data-tid="name"]');

    await doubleClickOnBoardA(page, '[data-tid="name"]');
    await expect(field).toHaveValue("A");
    await field.fill("Renamed");
    await field.press("Enter");
    await expect(name).toHaveText("Renamed");
    await expect(field).toHaveCount(0);
    expect(await tokenOf(page, "A")).toBe(token);

    await page.evaluate(() => {
      const watcher = window as NameWatcherWindow;
      const names = new Set<string>();
      let blankFrames = 0;
      const sample = () => {
        const frame =
          document.querySelector<HTMLIFrameElement>('iframe[title="A"]');
        const source = frame?.contentWindow ?? null;
        const shown =
          source === null ? undefined : watcher.__boardNames?.get(source);
        if (
          frame === null ||
          shown === undefined ||
          shown === "" ||
          getComputedStyle(frame).visibility !== "visible"
        )
          blankFrames += 1;
        else names.add(shown);
        requestAnimationFrame(sample);
      };
      sample();
      watcher.__shownNames = () => ({ names: [...names], blankFrames });
    });
    const shownNames = () =>
      page.evaluate(() => (window as NameWatcherWindow).__shownNames?.());

    // The board is loaded again for the stylesheet, from the file as it was
    // reported before the text.
    await page.evaluate(() =>
      (window as ProbeWindow).__playProbe?.changeStylesheet(),
    );
    await page.waitForFunction(() =>
      Array.from(document.querySelectorAll("iframe")).some(
        (frame) =>
          frame instanceof HTMLIFrameElement &&
          frame.contentWindow !== null &&
          (window as NameWatcherWindow).__boardNames?.get(
            frame.contentWindow,
          ) === "A",
      ),
    );
    await nextFrames(page, 30);
    expect(await shownNames()).toEqual({ names: ["Renamed"], blankFrames: 0 });
    expect(await tokenOf(page, "A")).toBe(token);

    expect(
      await page.evaluate(() =>
        (window as ProbeWindow).__playProbe?.publishStampedBoardA(),
      ),
    ).toBe(true);
    // The page of the text's version takes the screen: its script ran anew.
    await expect.poll(() => tokenOf(page, "A")).not.toBe(token);
    await nextFrames(page, 6);
    expect(await shownNames()).toEqual({ names: ["Renamed"], blankFrames: 0 });
  });
});

/** Drags board B down by its title, and returns where its page is drawn. */
async function dragBoardB(
  page: Page,
): Promise<{ readonly from: number; readonly to: number }> {
  const frame = page.locator('iframe[title="B"]');
  const from = (await boxOf(frame)).y;
  const title = await boxOf(
    page.locator("[data-canvas-board-handle]").getByText("B", { exact: true }),
  );
  const x = title.x + title.width / 2;
  const y = title.y + title.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x, y + 150, { steps: 10 });
  await page.mouse.up();
  await expect.poll(async () => (await boxOf(frame)).y).toBeGreaterThan(from);
  return { from, to: (await boxOf(frame)).y };
}

async function topOfBoardB(page: Page): Promise<number> {
  return (await boxOf(page.locator('iframe[title="B"]'))).y;
}

test.describe("undo of a retyped text", () => {
  test("Ctrl+Z takes back a later move first, then the text, on the same page, and Redo brings the text back", async ({
    page,
  }) => {
    await open(page);
    const token = await tokenOf(page, "A");
    const field = page.getByRole("textbox", { name: "Edit element text" });
    const name = board(page, "A").locator('[data-tid="name"]');
    await doubleClickOnBoardA(page, '[data-tid="name"]');
    await expect(field).toHaveValue("A");
    await field.fill("Renamed");
    await field.press("Enter");
    await expect(field).toHaveCount(0);
    const moved = await dragBoardB(page);

    await page.keyboard.press("ControlOrMeta+z");
    await expect.poll(() => topOfBoardB(page)).toBeCloseTo(moved.from, 0);
    await expect(name).toHaveText("Renamed");

    await page.keyboard.press("ControlOrMeta+z");
    await expect(name).toHaveText("A");
    expect(await tokenOf(page, "A")).toBe(token);

    await page.getByRole("button", { name: /, zoom$/ }).click();
    await page.getByRole("menuitem", { name: /^Redo/ }).click();
    await expect(name).toHaveText("Renamed");
    expect(await tokenOf(page, "A")).toBe(token);
    expect(await topOfBoardB(page)).toBeCloseTo(moved.from, 0);
  });

  test("Ctrl+Z in the open text field leaves the canvas's last step", async ({
    page,
  }) => {
    await open(page);
    const field = page.getByRole("textbox", { name: "Edit element text" });
    const moved = await dragBoardB(page);
    await doubleClickOnBoardA(page, '[data-tid="name"]');
    await expect(field).toHaveValue("A");
    await field.pressSequentially("Typed");

    await page.keyboard.press("ControlOrMeta+z");
    // Closing the field comes after the press, so the press has been handled.
    await field.press("Escape");
    await expect(field).toHaveCount(0);
    expect(await topOfBoardB(page)).toBeCloseTo(moved.to, 0);

    await page.keyboard.press("ControlOrMeta+z");
    await expect.poll(() => topOfBoardB(page)).toBeCloseTo(moved.from, 0);
  });
});

test.describe("the C keyboard shortcut toggles comment mode", () => {
  test("a second C exits comment mode, and another tool key cannot steal it first", async ({
    page,
  }) => {
    await open(page);
    const pane = page.getByRole("application", { name: "Canvas workspace" });
    const box = await pane.boundingBox();
    if (box === null) throw new Error("the canvas pane has no box");

    await page.mouse.click(box.x + 80, box.y + box.height - 40);
    await page.keyboard.press("c");
    await expect(commentsToggle(page)).toHaveAttribute("aria-pressed", "true");

    await page.keyboard.press("n");
    await page.mouse.click(box.x + 80, box.y + box.height - 40);
    await expect(
      page.getByRole("dialog", { name: "New comment" }),
    ).toBeVisible();
    await page.getByRole("button", { name: "Cancel" }).click();

    // Return focus without planting another comment.
    await canvasSurface(page).focus();
    await page.keyboard.press("c");
    await expect(commentsToggle(page)).toHaveAttribute("aria-pressed", "false");
  });
});

test("Fit to screen shows the whole canvas from every zoom", async ({
  page,
}) => {
  await open(page);
  const zoomMenu = page.getByRole("button", { name: /%, zoom$/ });
  const choose = async (name: RegExp): Promise<void> => {
    await zoomMenu.click();
    await page.getByRole("menuitem", { name }).click();
  };
  const view = (): Promise<string> => viewportTransform(page);

  await choose(/^Fit to screen$/);
  await waitForCanvasFitted(page);
  // Centred to the pixel can still be a frame short of the end.
  let fitted = await view();
  await expect(async () => {
    const before = fitted;
    await nextFrames(page, 3);
    fitted = await view();
    expect(fitted).toBe(before);
  }).toPass({ timeout: 2000 });

  await choose(/^Zoom in/);
  await choose(/^Zoom in/);
  await expect.poll(view).not.toBe(fitted);
  await choose(/^Fit to screen$/);
  await expect.poll(view).toBe(fitted);
});

test.describe("relative links and the query-navigation reload", () => {
  // Each board's own page links to the other (A's link carries a query, B's
  // does not), and the bootstrap only intercepts a link's click in Play -
  // see canvas-bootstrap.ts's click listener.
  test("a query-carrying link reloads the target board in place, and the bridge still answers after it, and after the trip back", async ({
    page,
  }) => {
    await open(page);
    await page.getByRole("button", { name: "Play A on canvas" }).click();
    await expect(
      page.getByRole("button", { name: "Stop A (Escape)" }),
    ).toBeVisible();

    // Keyboard activation avoids cross-frame pointer rounding at canvas zoom.
    await board(page, "A").locator('[data-tid="link"]').press("Enter");
    // The hop moves play to B and reveals it once.
    await expect(
      page.getByRole("button", { name: "Stop B (Escape)" }),
    ).toBeVisible();
    await waitForBoardCentred(page, "B");
    // The reload lands with the query applied, not dropped.
    await expect
      .poll(() =>
        board(page, "B")
          .locator("body")
          .evaluate(() => location.search),
      )
      .toBe("?step=2");

    // The trip back never needs a reload (B's query, A's none), but clicking
    // it still exercises the bridge the reload just re-handshook: if that
    // handshake left it rejecting requests, this click - and the relative
    // link notification it depends on - would simply never land.
    await board(page, "B").locator('[data-tid="link"]').press("Enter");
    await waitForBoardCentred(page, "A");

    // And the editor itself is still live, not stuck behind the reload.
    await commentsToggle(page).click();
    await expect(commentsToggle(page)).toHaveAttribute("aria-pressed", "true");
  });
});

test.describe("the sidebar's draft across a fullscreen exit and reenter", () => {
  test("a reply typed in fullscreen survives Back to canvas and reentering, and Edit's menu is reachable there too", async ({
    page,
  }) => {
    await open(page);
    await page.getByRole("button", { name: "Play A fullscreen" }).click();
    await commentsToggle(page).click();
    await commentPin(page, 1).click();
    await expect(commentsSidebar(page)).toBeVisible();

    const reply = commentsSidebar(page).locator('[contenteditable="true"]');
    await reply.fill("in progress reply");

    await page.getByRole("button", { name: "Back to canvas" }).click();
    await expect(canvasSurface(page)).not.toHaveAttribute(
      "data-canvas-fullscreen",
      "true",
    );

    // The rail sidebar is a sibling of the tile, so leaving fullscreen must
    // not unmount it or drop the left-panel selection the pin click made -
    // the typed reply has to still be there after a round trip.
    await page.getByRole("button", { name: "Play A fullscreen" }).click();
    await expect(canvasSurface(page)).toHaveAttribute(
      "data-canvas-fullscreen",
      "true",
    );
    await expect(commentsSidebar(page)).toBeVisible();
    await expect(reply).toHaveText("in progress reply");

    // The actions menu (and the composer it opens) portal to
    // `document.body`; fullscreen is tile-scoped ordinary stacking, so the
    // menu must still be clickable while a board is fullscreen. A real click
    // through to a state change - the edit composer appearing, pre-filled
    // and typable - is what tells "exists in the DOM" apart from "actually
    // reachable" in that stack.
    await commentsSidebar(page)
      .getByRole("button", { name: "Comment actions" })
      .click();
    await page.getByRole("menuitem", { name: "Edit" }).click();
    const editDraft = commentsSidebar(page)
      .locator('[contenteditable="true"]')
      .first();
    await expect(editDraft).toContainText("about boards/a.html");
    // Once the closing menu has had its turn with the focus, typing goes on
    // behind the text.
    await expect(page.getByRole("menu")).toHaveCount(0);
    await expect(editDraft).toBeFocused();
    await page.keyboard.type(", typed");
    await expect(editDraft).toHaveText("about boards/a.html, typed");
    await editDraft.fill("about boards/a.html, edited in fullscreen");
    await expect(editDraft).toHaveText(
      "about boards/a.html, edited in fullscreen",
    );
  });
});

// A board being tried out hears Escape before the board does: a handler that
// cancels the key or a native control (such as a dialog) keeps the press, and
// any other Escape goes on to the board. The mock's controls are opened by a
// click in the page, never open at load.
test.describe("the mock hears Escape first while a board is tried out", () => {
  const popup = (page: Page) => board(page, "A").locator('[data-tid="popup"]');
  const uncancelledPopup = (page: Page) =>
    board(page, "A").locator('[data-tid="uncancelled-popup"]');
  const animated = (page: Page) =>
    board(page, "A").locator('[data-tid="animated"]');
  const dialog = (page: Page) =>
    board(page, "A").locator('[data-tid="dialog"]');
  const fullscreenAttribute = "data-canvas-fullscreen";

  /**
   * A click that gives the board's page the keyboard. The frame being the
   * active element is not yet that: a key pressed before the page has focus
   * goes to the app instead, so the click repeats until the page reports it.
   */
  async function focusBoard(page: Page): Promise<void> {
    const iframe = page.locator('iframe[title="A"]');
    await expect
      .poll(async () => {
        const box = await iframe.boundingBox();
        if (box === null) return false;
        await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
        return board(page, "A")
          .locator("body")
          .evaluate(() => document.hasFocus());
      })
      .toBe(true);
  }

  /** The page's own click handler, run in the page, so the keyboard stays where it was. */
  async function startMock(page: Page, testId: string): Promise<void> {
    await board(page, "A")
      .locator(`[data-tid="${testId}"]`)
      .dispatchEvent("click");
  }

  async function startAnimation(page: Page): Promise<void> {
    await startMock(page, "start-animation");
    const readOpacity = () =>
      animated(page).evaluate((element) =>
        element instanceof HTMLElement ? element.style.opacity : "",
      );
    await expect.poll(readOpacity).not.toBe("");
    const firstOpacity = await readOpacity();
    await expect.poll(readOpacity).not.toBe(firstOpacity);
  }

  async function playFullscreen(page: Page): Promise<void> {
    await open(page);
    await page.getByRole("button", { name: "Play A fullscreen" }).click();
    await expect(canvasSurface(page)).toHaveAttribute(
      fullscreenAttribute,
      "true",
    );
    await focusBoard(page);
  }

  async function expectFullscreen(page: Page, shown: boolean): Promise<void> {
    if (shown)
      await expect(canvasSurface(page)).toHaveAttribute(
        fullscreenAttribute,
        "true",
      );
    else
      await expect(canvasSurface(page)).not.toHaveAttribute(
        fullscreenAttribute,
        "true",
      );
  }

  test("in full view the first Escape closes a cancelling popup and the second leaves", async ({
    page,
  }) => {
    await playFullscreen(page);
    await startMock(page, "open-popup");
    await expect(popup(page)).toHaveClass(/open/);

    await page.keyboard.press("Escape");
    await expect(popup(page)).not.toHaveClass(/open/);
    await nextFrames(page, 5);
    await expectFullscreen(page, true);

    await page.keyboard.press("Escape");
    await expectFullscreen(page, false);
  });

  test("expanded over the window in full view, Escape closes the popup, then leaves full view, then lowers the canvas", async ({
    page,
  }) => {
    await playFullscreen(page);
    await page.getByRole("button", { name: "Expand", exact: true }).click();
    const expanded = page.getByRole("dialog", { name: "Canvas", exact: true });
    await expect(expanded).toBeVisible();
    // Raising the canvas lays the board out again, and the key must come
    // from inside it.
    await focusBoard(page);
    await startMock(page, "open-popup");
    await expect(popup(page)).toHaveClass(/open/);

    await page.keyboard.press("Escape");
    await expect(popup(page)).not.toHaveClass(/open/);
    await nextFrames(page, 5);
    await expectFullscreen(page, true);
    await expect(expanded).toBeVisible();

    await page.keyboard.press("Escape");
    await expectFullscreen(page, false);
    await expect(expanded).toBeVisible();

    await page.keyboard.press("Escape");
    await expect(expanded).toBeHidden();
  });

  test("in full view a popup that hides without cancelling closes and leaves on one Escape", async ({
    page,
  }) => {
    await playFullscreen(page);
    await startMock(page, "open-uncancelled-popup");
    await expect(uncancelledPopup(page)).toHaveClass(/open/);

    await page.keyboard.press("Escape");
    await expect(uncancelledPopup(page)).not.toHaveClass(/open/);
    await expectFullscreen(page, false);
  });

  test("in full view a script-animated mock leaves on the first Escape", async ({
    page,
  }) => {
    await playFullscreen(page);
    await startAnimation(page);

    await page.keyboard.press("Escape");
    await expectFullscreen(page, false);
  });

  test("playing in place, a script-animated mock stops Play on the first Escape", async ({
    page,
  }) => {
    await open(page);
    await page.getByRole("button", { name: "Play A on canvas" }).click();
    await expect(
      page.getByRole("button", { name: "Stop A (Escape)" }),
    ).toBeVisible();
    await focusBoard(page);
    await startAnimation(page);

    await page.keyboard.press("Escape");
    await expect(
      page.getByRole("button", { name: "Play A on canvas" }),
    ).toBeVisible();
  });

  test("in full view the first Escape closes a native dialog and the second leaves", async ({
    page,
  }) => {
    await playFullscreen(page);
    await startMock(page, "open-dialog");
    await expect(dialog(page)).toHaveJSProperty("open", true);

    await page.keyboard.press("Escape");
    await expect(dialog(page)).toHaveJSProperty("open", false);
    await nextFrames(page, 5);
    await expectFullscreen(page, true);

    await page.keyboard.press("Escape");
    await expectFullscreen(page, false);
  });

  test("in full view a mock that cancels Escape keeps the board on every press", async ({
    page,
  }) => {
    await playFullscreen(page);
    await startMock(page, "trap-escape");

    for (const heard of ["1", "2", "3"]) {
      await page.keyboard.press("Escape");
      // The mock hearing the press is the positive event; the frames after it
      // are where a leave would show. The mock counts in the window's name, not
      // in its markup, so cancelling the key is the only answer it gives.
      await expect
        .poll(() =>
          board(page, "A")
            .locator("body")
            .evaluate(() => window.name),
        )
        .toBe(heard);
      await nextFrames(page, 5);
      await expectFullscreen(page, true);
    }
  });

  test("in full view a mock whose Escape handler changes nothing leaves on one press", async ({
    page,
  }) => {
    await playFullscreen(page);
    await expect(popup(page)).not.toHaveClass(/open/);

    await page.keyboard.press("Escape");

    await expectFullscreen(page, false);
  });

  test("playing in place, the first Escape closes a popup and the board keeps playing, then the second stops it", async ({
    page,
  }) => {
    await open(page);
    await page.getByRole("button", { name: "Play A on canvas" }).click();
    await expect(
      page.getByRole("button", { name: "Stop A (Escape)" }),
    ).toBeVisible();
    await focusBoard(page);
    await startMock(page, "open-popup");
    await expect(popup(page)).toHaveClass(/open/);

    await page.keyboard.press("Escape");
    await expect(popup(page)).not.toHaveClass(/open/);
    await nextFrames(page, 5);
    await expect(
      page.getByRole("button", { name: "Stop A (Escape)" }),
    ).toBeVisible();

    await page.keyboard.press("Escape");
    await expect(
      page.getByRole("button", { name: "Play A on canvas" }),
    ).toBeVisible();
  });

  test("under the comment shield the mock does not hear Escape, and Escape leaves comment mode", async ({
    page,
  }) => {
    await open(page);
    await page.getByRole("button", { name: "Play A on canvas" }).click();
    await focusBoard(page);
    await startMock(page, "open-popup");
    await expect(popup(page)).toHaveClass(/open/);
    await commentsToggle(page).click();
    await expect(commentsToggle(page)).toHaveAttribute("aria-pressed", "true");
    // The shield covers the board, so the keyboard goes back by focus alone.
    await page.locator('iframe[title="A"]').focus();

    await page.keyboard.press("Escape");

    await expect(commentsToggle(page)).toHaveAttribute("aria-pressed", "false");
    await expect(popup(page)).toHaveClass(/open/);
  });

  test("in edit mode the mock does not hear Escape", async ({ page }) => {
    await open(page);
    // A click never reaches a board being edited, so the page opens it.
    await popup(page).evaluate((element) => element.classList.add("open"));
    await expect(popup(page)).toHaveClass(/open/);
    await page.locator('iframe[title="A"]').focus();

    await page.keyboard.press("Escape");
    await nextFrames(page, 5);

    await expect(popup(page)).toHaveClass(/open/);
  });
});

test.describe("pins for comments on one element", () => {
  // Threads on one element measure the same box; their pins must still be two
  // separate buttons, one under the other, each opening its own thread.
  test("two threads on one element get two pins, one below the other, each opening its own thread", async ({
    page,
  }) => {
    await open(page);
    await page.evaluate(() =>
      (window as ProbeWindow).__playProbe?.addSecondThreadOnBoardA(),
    );
    const first = page.locator('[data-comment-pin="thread-a"]');
    const second = page.locator('[data-comment-pin="thread-a-second"]');
    await expect(first).toBeVisible();
    await expect(second).toBeVisible();

    const firstBox = await first.boundingBox();
    const secondBox = await second.boundingBox();
    if (!firstBox || !secondBox) throw new Error("a pin is not laid out");
    // The older thread has the lower number and stays at the element's corner.
    expect(firstBox.y).toBeLessThan(secondBox.y);
    expect(secondBox.x).toBeCloseTo(firstBox.x, 0);
    // Directly below, clear of the first: a pin's height plus a 0.25rem gap
    // (the pin is 1.5rem), measured in whatever scale the canvas is at.
    expect(secondBox.y - firstBox.y).toBeCloseTo(
      firstBox.height * (1.75 / 1.5),
      0,
    );

    await clickPinAndWaitForReveal(
      page,
      second,
      () => boardOffCentre(page, "A"),
      8,
    );
    await expect(second).toHaveClass(/ring-2/);
    await expect(first).not.toHaveClass(/ring-2/);
    await first.click();
    await expect(first).toHaveClass(/ring-2/);
    await expect(second).not.toHaveClass(/ring-2/);
  });
});

/** The board whose frame is nearer to a pin, by horizontal position. */
async function boardNearestPin(page: Page, number: number) {
  const pin = await commentPin(page, number).boundingBox();
  const boardA = await page.locator('iframe[title="A"]').boundingBox();
  const boardB = await page.locator('iframe[title="B"]').boundingBox();
  if (!pin || !boardA || !boardB)
    throw new Error("a pin or board is not laid out");
  return Math.abs(pin.x - boardA.x) < Math.abs(pin.x - boardB.x) ? "A" : "B";
}

test.describe("comment pin numbers", () => {
  // Numbers follow when each thread was created, not where its anchor sits, so
  // a comment made later never renumbers the pins already on the canvas.
  test("pins are numbered by creation, and a later comment takes the next number", async ({
    page,
  }) => {
    await open(page);
    await page.evaluate(() =>
      (window as ProbeWindow).__playProbe?.makeBoardBThreadOlder(),
    );

    // Board A comes first in the page, but its thread is the newer one.
    expect(await boardNearestPin(page, 1)).toBe("B");
    expect(await boardNearestPin(page, 2)).toBe("A");

    // The empty-canvas thread sits before every board in the page but is the
    // newest, so it takes number 3 and the others keep theirs.
    await page.evaluate(() =>
      (window as ProbeWindow).__playProbe?.addPointThread(),
    );
    await expect(commentPin(page, 3)).toBeVisible();
    expect(await boardNearestPin(page, 1)).toBe("B");
    expect(await boardNearestPin(page, 2)).toBe("A");
  });

  test("sidebar cards match the canvas pin numbers, stay circular for multi-digit pins, keep resolved pin opacity, and fit a narrow sidebar", async ({
    page,
  }) => {
    await open(page);
    await page.evaluate(() =>
      (window as ProbeWindow).__playProbe?.seedSidebarPinLayout(),
    );

    // Canvas pins: B = 1, whole-canvas = slot 2 (no pin), A = 3, 8 resolved = 4..11, point = 12.
    const pinB = page.locator('[data-comment-pin="thread-b"]');
    const pinA = page.locator('[data-comment-pin="thread-a"]');
    const pinPoint = page.locator('[data-comment-pin="thread-point"]');
    await expect(pinB).toHaveText("1");
    await expect(pinA).toHaveText("3");
    await expect(pinPoint).toHaveText("12");

    await pinB.click();
    const sidebar = commentsSidebar(page);
    await expect(sidebar).toBeVisible();

    const cards = sidebar.locator('[data-slot="comment-thread-card"]');
    await expect(cards).toHaveCount(4);

    // Each anchored sidebar card carries the exact same numeral as its canvas pin;
    // the whole-canvas card carries none.
    const cardA = sidebar
      .getByRole("button", { name: /^Pin 3,/ })
      .locator("..");
    const cardB = sidebar
      .getByRole("button", { name: /^Pin 1,\s+Board B headline/ })
      .locator("..");
    const cardPoint = sidebar
      .getByRole("button", { name: /^Pin 12,\s+Canvas spacing/ })
      .locator("..");
    const cardWhole = sidebar
      .getByRole("button", { name: /^Whole canvas\b/ })
      .locator("..");

    await expect(cardA.locator('[data-slot="comment-thread-pin"]')).toHaveText(
      "3",
    );
    await expect(cardB.locator('[data-slot="comment-thread-pin"]')).toHaveText(
      "1",
    );
    await expect(
      cardPoint.locator('[data-slot="comment-thread-pin"]'),
    ).toHaveText("12");
    await expect(
      cardWhole.locator('[data-slot="comment-thread-pin"]'),
    ).toHaveCount(0);

    // Single-digit and double-digit badges both measure as circles, aligned
    // cleanly beside bare (centered) and quoted (top-aligned) headers.
    const geometry = await sidebar.evaluate((root) => {
      const measurePin = (selectorText: string) => {
        const pin = Array.from(
          root.querySelectorAll<HTMLElement>(
            '[data-slot="comment-thread-pin"]',
          ),
        ).find((node) => node.textContent === selectorText);
        if (pin === undefined) return null;
        const toggle = pin.closest<HTMLElement>(
          '[data-slot="comment-thread-toggle"]',
        );
        const textCol = pin.nextElementSibling;
        if (toggle === null || !(textCol instanceof HTMLElement)) return null;
        const pinRect = pin.getBoundingClientRect();
        const colRect = textCol.getBoundingClientRect();
        return {
          width: pinRect.width,
          height: pinRect.height,
          pinRight: pinRect.right,
          colLeft: colRect.left,
          pinTop: pinRect.top,
          colTop: colRect.top,
          pinCenterY: pinRect.top + pinRect.height / 2,
          colCenterY: colRect.top + colRect.height / 2,
        };
      };
      return {
        quoted: measurePin("1"),
        bare: measurePin("3"),
        doubleDigit: measurePin("12"),
      };
    });
    if (
      geometry.quoted === null ||
      geometry.bare === null ||
      geometry.doubleDigit === null
    )
      throw new Error("expected pin badges were not laid out");
    for (const badge of [
      geometry.quoted,
      geometry.bare,
      geometry.doubleDigit,
    ]) {
      expect(badge.width).toBeGreaterThanOrEqual(19);
      expect(Math.abs(badge.width - badge.height)).toBeLessThanOrEqual(1);
      expect(badge.pinRight).toBeLessThanOrEqual(badge.colLeft + 0.5);
    }
    expect(
      Math.abs(geometry.quoted.pinTop - geometry.quoted.colTop),
    ).toBeLessThanOrEqual(2);
    expect(
      Math.abs(geometry.bare.pinCenterY - geometry.bare.colCenterY),
    ).toBeLessThanOrEqual(2);

    // Narrow sidebar width: zero horizontal overflow and multi-digit badge stays circular.
    await sidebar.evaluate((el) => {
      el.style.width = "200px";
    });
    await nextFrames(page, 2);
    const narrowCheck = await sidebar.evaluate((root) => {
      const overflowing = Array.from(
        root.querySelectorAll<HTMLElement>('[data-slot="comment-thread-card"]'),
      ).filter((card) => card.scrollWidth > card.clientWidth + 1).length;
      const pin12 = Array.from(
        root.querySelectorAll<HTMLElement>('[data-slot="comment-thread-pin"]'),
      ).find((node) => node.textContent === "12");
      const rect = pin12?.getBoundingClientRect() ?? null;
      return {
        overflowing,
        width: rect?.width ?? 0,
        height: rect?.height ?? 0,
      };
    });
    expect(narrowCheck.overflowing).toBe(0);
    expect(narrowCheck.width).toBeGreaterThanOrEqual(19);
    expect(
      Math.abs(narrowCheck.width - narrowCheck.height),
    ).toBeLessThanOrEqual(1);

    // Resolved tab keeps original numbers (4..11) and keeps the pin badge opaque
    // (full contrast) while dimming the card's text column.
    await sidebar.getByRole("tab", { name: "Resolved" }).click();
    const resolvedPin = sidebar
      .locator('[data-slot="comment-thread-card"][data-resolved="true"]')
      .first()
      .locator('[data-slot="comment-thread-pin"]');
    await expect(resolvedPin).toHaveText("4");
    const opacities = await resolvedPin.evaluate((pin) => {
      let effectivePinOpacity = 1;
      for (
        let node: Element | null = pin;
        node !== null;
        node = node.parentElement
      ) {
        effectivePinOpacity *= Number.parseFloat(
          window.getComputedStyle(node).opacity,
        );
      }
      const textCol = pin.nextElementSibling;
      const textColOpacity =
        textCol instanceof HTMLElement
          ? Number.parseFloat(window.getComputedStyle(textCol).opacity)
          : 1;
      return { effectivePinOpacity, textColOpacity };
    });
    expect(opacities.effectivePinOpacity).toBeCloseTo(1, 2);
    expect(opacities.textColOpacity).toBeCloseTo(0.7, 2);
  });
});

test.describe("Play gives the board the keyboard", () => {
  const boardHasFocus = (page: Page) =>
    board(page, "A")
      .locator("body")
      .evaluate(() => document.hasFocus());

  test("clicking Play focuses the board's page without clicking inside it", async ({
    page,
  }) => {
    await open(page);
    await page.getByRole("button", { name: "Play A on canvas" }).click();
    await expect(
      page.getByRole("button", { name: "Stop A (Escape)" }),
    ).toBeVisible();

    await expect.poll(() => boardHasFocus(page)).toBe(true);
  });

  // A page loading out of sight can only be caught with the keyboard if the
  // app's page knows which frame has it.
  test("after Play, the app can tell when the keyboard moves to another board", async ({
    page,
  }) => {
    await open(page);
    await page.getByRole("button", { name: "Play A on canvas" }).click();
    await expect.poll(() => boardHasFocus(page)).toBe(true);

    await page.locator('iframe[title="B"]').evaluate((frame) => {
      if (frame instanceof HTMLIFrameElement) frame.contentWindow?.focus();
    });

    await expect
      .poll(() =>
        page.evaluate(() => document.activeElement?.getAttribute("title")),
      )
      .toBe("B");
  });

  test("right after Play, one Escape stops Play and returns focus to the canvas", async ({
    page,
  }) => {
    await open(page);
    await page.getByRole("button", { name: "Play A on canvas" }).click();
    await expect(
      page.getByRole("button", { name: "Stop A (Escape)" }),
    ).toBeVisible();

    await page.keyboard.press("Escape");

    await expect(
      page.getByRole("button", { name: "Play A on canvas" }),
    ).toBeVisible();
    await expect(page.locator(".react-flow__node.selected")).toHaveCount(0);
    await expect(canvasSurface(page)).toBeFocused();
    await expect.poll(() => boardHasFocus(page)).toBe(false);
  });

  test("right after Play, Tab and typing reach a field inside the board", async ({
    page,
  }) => {
    await open(page);
    await page.getByRole("button", { name: "Play A on canvas" }).click();
    await expect(
      page.getByRole("button", { name: "Stop A (Escape)" }),
    ).toBeVisible();

    await page.keyboard.press("Tab");
    await page.keyboard.type("typed");

    await expect(board(page, "A").locator('[data-tid="field"]')).toHaveValue(
      "typed",
    );
  });

  test("opening full view over a playing board keeps focus on Back to canvas and leaves on one Escape", async ({
    page,
  }) => {
    await open(page);
    await page.getByRole("button", { name: "Play A on canvas" }).click();
    await expect.poll(() => boardHasFocus(page)).toBe(true);

    await page.getByRole("button", { name: "Play A fullscreen" }).click();
    await expect(
      page.getByRole("button", { name: "Back to canvas" }),
    ).toBeFocused();

    await page.keyboard.press("Escape");
    await expect(canvasSurface(page)).not.toHaveAttribute(
      "data-canvas-fullscreen",
      "true",
    );
  });
});

test.describe("revealing a pin while the comments sidebar opens", () => {
  test("clicking a board pin with the sidebar closed fits the whole board inside the narrowed stage", async ({
    page,
  }) => {
    await open(page);
    // Fitted to the narrowed stage, not to the old width.
    await clickPinAndWaitForReveal(
      page,
      commentPin(page, 2),
      () => boardOffCentre(page, "B"),
      8,
    );

    const stageBox = await boxOf(canvasStage(page));
    const boardBox = await boxOf(page.locator('iframe[title="B"]'));
    expect(boardBox.x).toBeGreaterThanOrEqual(stageBox.x);
    expect(boardBox.x + boardBox.width).toBeLessThanOrEqual(
      stageBox.x + stageBox.width,
    );
    expect(boardBox.y).toBeGreaterThanOrEqual(stageBox.y);
    expect(boardBox.y + boardBox.height).toBeLessThanOrEqual(
      stageBox.y + stageBox.height,
    );
  });

  test("clicking a canvas-point pin with the sidebar closed centres the point in the narrowed stage", async ({
    page,
  }) => {
    await open(page);
    await page.evaluate(() =>
      (window as ProbeWindow).__playProbe?.addPointThread(),
    );
    const pin = commentPin(page, 3);
    await clickPinAndWaitForReveal(
      page,
      pin,
      () => pointOffCentre(page, pin),
      4,
    );
  });

  test("after a reveal settles, a pan followed by a resize does not snap back to the board", async ({
    page,
  }) => {
    await open(page);
    await clickPinAndWaitForReveal(
      page,
      commentPin(page, 2),
      () => boardOffCentre(page, "B"),
      8,
    );

    const stageAfterOpen = await boxOf(canvasStage(page));
    const revealedBoard = await boxOf(page.locator('iframe[title="B"]'));
    // Wheel-pan on empty canvas below the board to move away from the fit.
    await page.mouse.move(
      stageAfterOpen.x + stageAfterOpen.width / 2,
      stageAfterOpen.y + stageAfterOpen.height - 20,
    );
    await page.mouse.wheel(400, 0);
    await expect
      .poll(
        async () =>
          (await page.locator('iframe[title="B"]').boundingBox())?.x ?? 0,
      )
      .toBeLessThan(revealedBoard.x - 50);
    await waitForSettle(page);
    const pannedBoard = await boxOf(page.locator('iframe[title="B"]'));

    // Resize the viewport: the sidebar stays 340px wide (`min(340px, 30vw)`),
    // so the stage narrows on the right without moving the panned board.
    await page.setViewportSize({ width: 1200, height: 900 });
    await expect
      .poll(async () => (await canvasStage(page).boundingBox())?.width ?? 0)
      .toBeLessThan(stageAfterOpen.width);
    await waitForViewportSteady(page);

    const afterResizeBoard = await boxOf(page.locator('iframe[title="B"]'));
    expect(Math.abs(afterResizeBoard.x - pannedBoard.x)).toBeLessThan(4);
  });

  test("opening and leaving full view within the reveal window does not refit the canvas", async ({
    page,
  }) => {
    // Drive the 1s reveal window on a paused clock so a slow runner cannot
    // spend the second before Escape leaves full view and mask a regression.
    await page.clock.install();
    await open(page);
    await expect(commentsSidebar(page)).toBeHidden();
    const stageBefore = await boxOf(canvasStage(page));

    const now = await page.evaluate(() => Date.now());
    await page.clock.pauseAt(now + 5_000);

    await commentPin(page, 2).click();
    await expect(commentsSidebar(page)).toBeVisible();
    await expect
      .poll(async () => (await canvasStage(page).boundingBox())?.width ?? 0)
      .toBeLessThan(stageBefore.width);
    const stageAfterOpen = await boxOf(canvasStage(page));
    // Advance past the sidebar refit's 200ms glide while staying inside the 1s window.
    await page.clock.runFor(400);

    const beforeFullscreen = readViewportTransform(
      await viewportTransform(page),
    );
    await page.getByRole("button", { name: "Play B fullscreen" }).click();
    await expect(canvasSurface(page)).toHaveAttribute(
      "data-canvas-fullscreen",
      "true",
    );

    // Narrow the window while full view is up so leaving full view (still
    // inside the 1s reveal window) changes the pane size and would visibly
    // refit board B if openFullscreen had not cleared the pending reveal.
    await page.setViewportSize({ width: 1100, height: 900 });
    await page.keyboard.press("Escape");
    await expect(canvasSurface(page)).not.toHaveAttribute(
      "data-canvas-fullscreen",
      "true",
    );
    await expect
      .poll(async () => (await canvasStage(page).boundingBox())?.width ?? 0)
      .toBeLessThan(stageAfterOpen.width);
    // Still under 1000ms total since the pin click, and long enough for any
    // wrongly re-fired 200ms refit glide to run to completion.
    await page.clock.runFor(400);

    const afterFullscreen = readViewportTransform(
      await viewportTransform(page),
    );
    await page.clock.resume();

    expect(afterFullscreen.scale).toBeCloseTo(beforeFullscreen.scale, 2);
    expect(Math.abs(afterFullscreen.x - beforeFullscreen.x)).toBeLessThan(4);
    expect(Math.abs(afterFullscreen.y - beforeFullscreen.y)).toBeLessThan(4);
  });

  test("clicking a board pin still refits when animation frames run ahead of React's passive viewport sync", async ({
    page,
  }) => {
    await runFramesAheadOfPassiveEffects(page);

    await open(page);

    await page.evaluate(() => {
      const target = document.querySelector('[aria-label="Canvas workspace"]');
      if (target === null) throw new Error("missing canvas workspace");
      const initial = target.getBoundingClientRect().width;
      const observer = new ResizeObserver((entries) => {
        if ((entries[0]?.contentRect.width ?? initial) < initial) {
          observer.disconnect();
          (window as LaggingSchedulerWindow).__lagNextPassiveTurns?.(8);
        }
      });
      observer.observe(target);
    });
    await clickPinAndWaitForReveal(
      page,
      commentPin(page, 2),
      () => boardOffCentre(page, "B"),
      8,
    );
    expect(
      await page.evaluate(
        () =>
          (window as LaggingSchedulerWindow).__deferredPassiveTurns?.() ?? 0,
      ),
    ).toBeGreaterThan(0);

    const stageBox = await boxOf(canvasStage(page));
    const boardBox = await boxOf(page.locator('iframe[title="B"]'));
    expect(boardBox.x).toBeGreaterThanOrEqual(stageBox.x);
    expect(boardBox.x + boardBox.width).toBeLessThanOrEqual(
      stageBox.x + stageBox.width,
    );
  });
});

/** The cursor the browser shows at a point: that of the element on top there. */
async function cursorAt(
  page: Page,
  point: { readonly x: number; readonly y: number },
): Promise<string | null> {
  await page.mouse.move(point.x, point.y);
  return page.evaluate(({ x, y }) => {
    const top = document.elementFromPoint(x, y);
    return top === null ? null : getComputedStyle(top).cursor;
  }, point);
}

/** Chooses `title` in the Pages menu, which glides to that board. */
async function chooseBoardInPagesMenu(
  page: Page,
  title: string,
): Promise<void> {
  await page.getByRole("button", { name: "Pages", exact: true }).click();
  await page
    .getByRole("list", { name: "Board reading order" })
    .getByRole("button", { name: title })
    .click();
}

async function chooseInZoomMenu(page: Page, item: string): Promise<void> {
  await page.getByRole("button", { name: /, zoom$/ }).click();
  await page.getByRole("menuitem", { name: item }).click();
}

test.describe("a camera glide", () => {
  /** Lets the next animation frames run before React's viewport sync. */
  const lagPassiveEffects = (page: Page) =>
    page.evaluate(() =>
      (window as LaggingSchedulerWindow).__lagNextPassiveTurns?.(12),
    );
  const deferredTurns = (page: Page) =>
    page.evaluate(
      () => (window as LaggingSchedulerWindow).__deferredPassiveTurns?.() ?? 0,
    );

  test("to a board chosen in the Pages menu lands on it when animation frames run ahead of React", async ({
    page,
  }) => {
    await runFramesAheadOfPassiveEffects(page);
    await open(page);
    await lagPassiveEffects(page);

    await chooseBoardInPagesMenu(page, "B");

    await waitForBoardCentred(page, "B");
    expect(await deferredTurns(page)).toBeGreaterThan(0);
  });

  test("to fit the page shows every board when animation frames run ahead of React", async ({
    page,
  }) => {
    await runFramesAheadOfPassiveEffects(page);
    await open(page);
    await chooseInZoomMenu(page, "100%");
    await expect
      .poll(async () => readViewportTransform(await viewportTransform(page)))
      .toMatchObject({ scale: 1 });
    await lagPassiveEffects(page);

    await chooseInZoomMenu(page, "Fit to screen");

    await expect(async () => {
      const stage = await boxOf(canvasStage(page));
      const first = await boxOf(page.locator('iframe[title="A"]'));
      const last = await boxOf(page.locator('iframe[title="B"]'));
      const left = first.x - stage.x;
      const right = stage.x + stage.width - (last.x + last.width);
      expect(left).toBeGreaterThan(0);
      expect(Math.abs(left - right)).toBeLessThan(2);
    }).toPass({ timeout: 2000 });
    expect(await deferredTurns(page)).toBeGreaterThan(0);
  });

  test.describe("stops at once", () => {
    // d3-zoom binds its touch listeners only on a touch-capable page.
    test.use({ hasTouch: true });

    interface View {
      readonly scale: number;
      readonly x: number;
      readonly y: number;
    }
    /** Free canvas under the boards, where a gesture meets no page. */
    const freeSpot = async (page: Page) => {
      const stage = await boxOf(canvasStage(page));
      return { x: stage.x + stage.width / 2, y: stage.y + stage.height - 40 };
    };
    const pinch = async (page: Page): Promise<void> => {
      const spot = await freeSpot(page);
      const cdp = await page.context().newCDPSession(page);
      const touchPoints = (halfGap: number) => [
        { x: spot.x - halfGap, y: spot.y, id: 0 },
        { x: spot.x + halfGap, y: spot.y, id: 1 },
      ];
      await cdp.send("Input.dispatchTouchEvent", {
        type: "touchStart",
        touchPoints: touchPoints(50),
      });
      await cdp.send("Input.dispatchTouchEvent", {
        type: "touchMove",
        touchPoints: touchPoints(75),
      });
      await cdp.send("Input.dispatchTouchEvent", {
        type: "touchEnd",
        touchPoints: [],
      });
    };

    const takeovers: readonly {
      readonly by: string;
      readonly act: (page: Page) => Promise<void>;
      readonly end: (at: View) => Partial<View>;
    }[] = [
      {
        by: "a wheel",
        act: async (page) => {
          const spot = await freeSpot(page);
          await page.mouse.move(spot.x, spot.y);
          await page.mouse.wheel(0, 30);
        },
        end: (at) => ({ ...at, y: at.y - 30 }),
      },
      {
        by: "a drag",
        act: async (page) => {
          const spot = await freeSpot(page);
          await page.mouse.move(spot.x, spot.y);
          await page.mouse.down({ button: "middle" });
          await page.mouse.move(spot.x + 50, spot.y - 20, { steps: 2 });
          await page.mouse.up({ button: "middle" });
        },
        end: (at) => ({ ...at, x: at.x + 50, y: at.y - 20 }),
      },
      {
        by: "a pinch",
        act: pinch,
        end: (at) => ({ scale: at.scale * 1.5 }),
      },
    ];
    for (const { by, act, end } of takeovers)
      test(`for ${by}`, async ({ page }) => {
        await open(page);
        await page.clock.pauseAt(
          (await page.evaluate(() => Date.now())) + 5_000,
        );
        await chooseBoardInPagesMenu(page, "B");
        await page.clock.runFor(100);
        const start = readViewportTransform(await viewportTransform(page));

        await act(page);
        await page.clock.runFor(1_000);

        const view = readViewportTransform(await viewportTransform(page));
        for (const [key, value] of Object.entries(end(start)))
          expect(view[key as keyof View]).toBeCloseTo(value, 1);
        await page.clock.resume();
      });

    test("for a jump to another board", async ({ page }) => {
      await open(page);
      await page.clock.pauseAt((await page.evaluate(() => Date.now())) + 5_000);
      await chooseBoardInPagesMenu(page, "B");
      await page.clock.runFor(100);

      await chooseBoardInPagesMenu(page, "A");
      await page.clock.runFor(1_000);

      await waitForBoardCentred(page, "A");
      await page.clock.resume();
    });
  });
});

test.describe("the pointer over a canvas board", () => {
  // Only the title drags a board, so only there does the pointer offer to.
  test("is normal on the board, grab on its title, crosshair to comment, and grab on the canvas with the hand tool", async ({
    page,
  }) => {
    await open(page);
    const frameBox = await boxOf(page.locator('iframe[title="A"]'));
    // Low and to the left, clear of the board's comment pin.
    const body = {
      x: frameBox.x + frameBox.width * 0.2,
      y: frameBox.y + frameBox.height * 0.7,
    };
    const titleBox = await boxOf(
      page
        .locator("[data-canvas-board-handle]")
        .getByText("A", { exact: true }),
    );
    const title = {
      x: titleBox.x + titleBox.width / 2,
      y: titleBox.y + titleBox.height / 2,
    };
    const paneBox = await boxOf(
      page.getByRole("application", { name: "Canvas workspace" }),
    );
    const emptyCanvas = {
      x: paneBox.x + 80,
      y: paneBox.y + paneBox.height - 40,
    };

    await expect.poll(() => cursorAt(page, body)).toBe("default");
    expect(await cursorAt(page, title)).toBe("grab");

    await commentsToggle(page).click();
    await expect.poll(() => cursorAt(page, body)).toBe("crosshair");
    await commentsToggle(page).click();

    await page.getByRole("button", { name: "Hand (H)" }).click();
    await expect.poll(() => cursorAt(page, emptyCanvas)).toBe("grab");
    expect(await cursorAt(page, title)).toBe("grab");
  });
});

test.describe("comments on items drawn on the canvas", () => {
  async function idOfNode(node: Locator): Promise<string> {
    const id = await node.getAttribute("data-id");
    if (id === null) throw new Error("the node has no id");
    return id.replace(/^note:/, "");
  }

  async function addThread(
    page: Page,
    noteId: string,
    threadId: string,
  ): Promise<void> {
    await page.evaluate(
      ([note, thread]) =>
        (window as ProbeWindow).__playProbe?.addItemThread(note, thread),
      [noteId, threadId] as const,
    );
  }

  function pinOf(page: Page, threadId: string): Locator {
    return page.locator(`[data-comment-pin="${threadId}"]`);
  }

  /** A pin hangs to the left of its spot, so the spot is its top right. */
  async function spotOf(pin: Locator): Promise<Point> {
    const box = await boxOf(pin);
    return { x: box.x + box.width, y: box.y };
  }

  async function cornerOf(node: Locator): Promise<Point> {
    const box = await boxOf(node);
    return { x: box.x + box.width, y: box.y };
  }

  async function distance(pin: Locator, node: Locator): Promise<number> {
    const spot = await spotOf(pin);
    const corner = await cornerOf(node);
    return Math.hypot(spot.x - corner.x, spot.y - corner.y);
  }

  function expectAt(spot: Point, expected: Point): void {
    expect(Math.abs(spot.x - expected.x)).toBeLessThan(2);
    expect(Math.abs(spot.y - expected.y)).toBeLessThan(2);
  }

  /**
   * Whether the mark paints under a point of the screen, to a quarter pixel. A
   * pen stroke is a filled outline; the other marks paint only their line.
   */
  function paintsAt(node: Locator, point: Point): Promise<boolean> {
    return node
      .locator("svg > line, svg > path, svg > ellipse")
      .first()
      .evaluate((shape, { x, y }) => {
        if (!(shape instanceof SVGGeometryElement)) return false;
        const drawing = shape.ownerSVGElement;
        if (drawing === null) return false;
        const box = drawing.getBoundingClientRect();
        const units = drawing.viewBox.baseVal;
        const slack = [-0.25, 0, 0.25];
        return slack.some((across) =>
          slack.some((down) => {
            const inDrawing = {
              x: ((x + across - box.left) * units.width) / box.width,
              y: ((y + down - box.top) * units.height) / box.height,
            };
            return shape instanceof SVGPathElement
              ? shape.isPointInFill(inDrawing)
              : shape.isPointInStroke(inDrawing);
          }),
        );
      }, point);
  }

  test("in comment mode a rectangle is commented on by its line, and the board by a press inside it", async ({
    page,
  }) => {
    await open(page);
    const name = await pointOnBoard(page, "A", '[data-tid="name"]');
    await draw(page, "rect", [
      { x: name.x - 60, y: name.y - 25 },
      { x: name.x + 60, y: name.y + 25 },
    ]);
    const noteId = await idOfNode(markNode(page, "rect"));
    await page.keyboard.press("c");
    await expect(commentsToggle(page)).toHaveAttribute("aria-pressed", "true");

    await page.mouse.click(name.x - 59, name.y);
    await expect
      .poll(() => draftAnchor(page))
      .toMatchObject({ kind: "canvas-point", noteId, label: "rectangle" });
    await page.getByRole("button", { name: "Cancel" }).click();

    await page.mouse.click(name.x, name.y);
    await expect
      .poll(() => draftAnchor(page))
      .toMatchObject({
        kind: "element",
        artboard: "boards/a.html",
        elementId: "name",
      });
  });

  test("a comment's pin sits on its item, where the item's kind has it", async ({
    page,
  }) => {
    await open(page);
    // All below the boards, on blank canvas.
    await draw(page, "rect", [
      { x: 100, y: 450 },
      { x: 220, y: 540 },
    ]);
    await draw(page, "oval", [
      { x: 280, y: 450 },
      { x: 420, y: 540 },
    ]);
    // Level, so the middle of its box is not on it.
    await draw(page, "line", [
      { x: 460, y: 500 },
      { x: 580, y: 500 },
    ]);
    // Let go in the middle of a fast sweep, which the painted stroke trails.
    const release = { x: 640, y: 470 };
    await draw(page, "pen", [{ x: 840, y: 450 }, { x: 780, y: 540 }, release]);
    for (const mark of ["rect", "oval", "line", "pen"] as const)
      await addThread(page, await idOfNode(markNode(page, mark)), mark);

    // The top right corner of a box.
    expectAt(
      await spotOf(pinOf(page, "rect")),
      await cornerOf(markNode(page, "rect")),
    );

    const middle = await spotOf(pinOf(page, "line"));
    expectAt(middle, { x: 520, y: 500 });
    expect(await paintsAt(markNode(page, "line"), middle)).toBe(true);

    const end = await spotOf(pinOf(page, "pen"));
    expect(await paintsAt(markNode(page, "pen"), end)).toBe(true);
    expect(Math.hypot(end.x - release.x, end.y - release.y)).toBeLessThan(30);

    // The top right of an oval's own curve.
    const curve = await spotOf(pinOf(page, "oval"));
    const box = await boxOf(markNode(page, "oval"));
    expect(curve.x).toBeGreaterThan(box.x + box.width * 0.75);
    expect(curve.y).toBeLessThan(box.y + box.height * 0.25);
    expect(await paintsAt(markNode(page, "oval"), curve)).toBe(true);
  });

  function outlineOf(node: Locator): Locator {
    return node.locator("[data-canvas-selection-outline]");
  }

  /** Adds a Text with the canvas's own tool, and ends its editing. */
  async function addText(
    page: Page,
    at: Point,
    words: string,
  ): Promise<Locator> {
    await page
      .getByRole("application", { name: "Canvas", exact: true })
      .focus();
    await page.keyboard.press("t");
    await page.mouse.click(at.x, at.y);
    const field = page.getByRole("textbox", { name: "Title text" });
    await field.fill(words);
    await field.press("Escape");
    await expect(field).toHaveCount(0);
    return page.locator(".react-flow__node-title");
  }

  interface Box extends Point {
    readonly width: number;
    readonly height: number;
  }

  function expectSameBox(actual: Box, expected: Box): void {
    expectAt(actual, expected);
    expect(Math.abs(actual.width - expected.width)).toBeLessThan(2);
    expect(Math.abs(actual.height - expected.height)).toBeLessThan(2);
  }

  test("in comment mode a drawn item is outlined by name under the pointer on its ink, and while its box is open", async ({
    page,
  }) => {
    await open(page);
    // 200 by 150 of the canvas, which opens at 60%.
    await draw(page, "rect", [
      { x: 100, y: 450 },
      { x: 220, y: 540 },
    ]);
    const rect = markNode(page, "rect");
    const onLine = { x: 101, y: 495 };
    const inside = { x: 160, y: 495 };
    await page.keyboard.press("c");

    await page.mouse.move(inside.x, inside.y);
    await nextFrames(page, 2);
    await expect(outlineOf(rect)).toHaveCount(0);

    await page.mouse.move(onLine.x, onLine.y);
    await expect(outlineOf(rect)).toHaveText("rectangle · 200×150");
    expect(
      await page.evaluate(({ x, y }) => {
        const under = document.elementFromPoint(x, y);
        return under === null ? null : getComputedStyle(under).cursor;
      }, onLine),
    ).toBe("crosshair");

    await page.mouse.click(onLine.x, onLine.y);
    await page.mouse.move(inside.x, inside.y);
    // The picked outline has no name, and needs no pointer.
    await expect(outlineOf(rect)).toHaveText("");
    expectSameBox(await boxOf(outlineOf(rect)), await boxOf(rect));

    await page.getByRole("button", { name: "Cancel" }).click();
    await expect(outlineOf(rect)).toHaveCount(0);
  });

  test("a Text is commented on by its words, and the canvas beside them is the canvas", async ({
    page,
  }) => {
    await open(page);
    const text = await addText(page, { x: 100, y: 480 }, "Launch");
    const noteId = await idOfNode(text);
    const words = await boxOf(text.locator("[data-canvas-note-text]"));
    const whole = await boxOf(text);
    const beside = {
      x: (words.x + words.width + whole.x + whole.width) / 2,
      y: words.y + words.height / 2,
    };
    await page.keyboard.press("c");

    await page.mouse.click(beside.x, beside.y);
    await expect
      .poll(() => draftAnchor(page))
      .toMatchObject({ kind: "canvas-point", label: "Pinned on canvas" });
    await page.getByRole("button", { name: "Cancel" }).click();

    await page.mouse.click(words.x + words.width / 2, beside.y);
    await expect
      .poll(() => draftAnchor(page))
      .toMatchObject({ noteId, label: 'text "Launch"' });
    await page.getByRole("button", { name: "Cancel" }).click();

    // With the select tool the whole box is still the Text.
    await commentsToggle(page).click();
    await expect(commentsToggle(page)).toHaveAttribute("aria-pressed", "false");
    await page.mouse.click(beside.x, beside.y);
    await expect(text).toContainClass("selected");
  });

  // Words wider than the Text's box are drawn smaller, to fit it. A Text's
  // padding is the canvas's own, whatever size the app's text is.
  for (const written of [
    { kind: "short", words: "Launch", uiText: "" },
    {
      kind: "shrunk",
      words: "Everything sign-up must do before it ships",
      uiText: "",
    },
    { kind: "tabbed", words: "Plan\tBuild\tShip", uiText: "" },
    { kind: "large-UI", words: "Launch", uiText: "48px" },
  ])
    test(`the outline and the pin of a ${written.kind} Text go by its words`, async ({
      page,
    }) => {
      await open(page);
      await page.evaluate((size) => {
        document.documentElement.style.fontSize = size;
      }, written.uiText);
      const text = await addText(page, { x: 100, y: 480 }, written.words);
      await addThread(page, await idOfNode(text), "words");
      const words = await boxOf(text.locator("[data-canvas-note-text]"));

      // The pin stands after the last letter, not over it.
      const pin = await boxOf(pinOf(page, "words"));
      expectAt(pin, { x: words.x + words.width, y: words.y });

      await page.keyboard.press("c");
      // Onto the words from elsewhere, as a hover begins.
      await page.mouse.move(600, 600);
      await page.mouse.move(words.x + 4, words.y + words.height / 2);
      expectSameBox(await boxOf(outlineOf(text)), words);
    });

  test("the pin of a Text stays at the end of its words while it is being resized", async ({
    page,
  }) => {
    await open(page);
    // Wider than the box, so a wider box draws the words larger.
    const text = await addText(
      page,
      { x: 100, y: 480 },
      "Everything sign-up must do before it ships",
    );
    await addThread(page, await idOfNode(text), "words");
    const words = text.locator("[data-canvas-note-text]");
    const drawn = await boxOf(words);
    await page.mouse.click(drawn.x + 4, drawn.y + drawn.height / 2);
    const corner = await centreOf(
      text.locator(".react-flow__resize-control.handle.bottom.right"),
    );

    await page.mouse.move(corner.x, corner.y);
    await page.mouse.down();
    await page.mouse.move(corner.x + 120, corner.y, { steps: 5 });

    // Still held.
    await expect
      .poll(async () => (await boxOf(words)).width - drawn.width)
      .toBeGreaterThan(60);
    await expect
      .poll(async () => {
        const [pin, shown] = [
          await boxOf(pinOf(page, "words")),
          await boxOf(words),
        ];
        return Math.hypot(pin.x - (shown.x + shown.width), pin.y - shown.y);
      })
      .toBeLessThan(2);
    await page.mouse.up();
  });

  test("the pin of a Text follows its words into another font", async ({
    page,
  }) => {
    await open(page);
    const text = await addText(page, { x: 100, y: 480 }, "Launch plan");
    const noteId = await idOfNode(text);
    await addThread(page, noteId, "first");
    const words = text.locator("[data-canvas-note-text]");
    const before = await boxOf(words);

    await page.evaluate(() =>
      document.documentElement.style.setProperty(
        "--traycer-font-heading",
        "monospace",
      ),
    );
    await expect
      .poll(async () => Math.abs((await boxOf(words)).width - before.width))
      .toBeGreaterThan(4);
    // Nothing else on the canvas changes, to draw the pins again.
    const after = await boxOf(words);
    await expect
      .poll(async () => {
        const pin = await boxOf(pinOf(page, "first"));
        return Math.hypot(pin.x - (after.x + after.width), pin.y - after.y);
      })
      .toBeLessThan(2);
  });

  for (const outlined of ["under the mouse", "with its box open"] as const)
    test(`the outline of a Text ${outlined} follows its words into another font`, async ({
      page,
    }) => {
      await open(page);
      const text = await addText(page, { x: 100, y: 480 }, "Launch plan");
      const words = text.locator("[data-canvas-note-text]");
      const before = await boxOf(words);
      const on = { x: before.x + 6, y: before.y + before.height / 2 };
      await page.keyboard.press("c");
      // Onto the words from elsewhere, as a hover begins.
      await page.mouse.move(600, 600);
      if (outlined === "under the mouse") await page.mouse.move(on.x, on.y);
      else {
        await page.mouse.click(on.x, on.y);
        await page.mouse.move(600, 600);
      }
      await expect(outlineOf(text)).toBeVisible();

      await page.evaluate(() =>
        document.documentElement.style.setProperty(
          "--traycer-font-heading",
          "monospace",
        ),
      );
      await expect
        .poll(async () => Math.abs((await boxOf(words)).width - before.width))
        .toBeGreaterThan(4);

      // Nothing else on the canvas changes, to draw the outline again.
      await expect
        .poll(async () =>
          Math.abs(
            (await boxOf(outlineOf(text))).width - (await boxOf(words)).width,
          ),
        )
        .toBeLessThan(2);
    });

  test("a long flat oval drawn thick takes a press anywhere it is painted", async ({
    page,
  }) => {
    await open(page);
    await page.evaluate(() =>
      (window as ProbeWindow).__playProbe?.addNote("flat", {
        type: "oval",
        page: "page",
        x: 100,
        y: 520,
        w: 180,
        h: 12,
        size: 24,
      }),
    );
    const oval = page.locator('.react-flow__node[data-id="note:flat"]');
    await expect(oval).toBeVisible();

    const pressed = await oval.evaluate((node) => {
      const painted = node.querySelector("svg > ellipse");
      if (!(painted instanceof SVGGeometryElement)) return null;
      const drawing = painted.ownerSVGElement;
      if (drawing === null) return null;
      const box = drawing.getBoundingClientRect();
      const units = drawing.viewBox.baseVal;
      const paints = (x: number, y: number): boolean =>
        painted.isPointInStroke({
          x: ((x - box.left) * units.width) / box.width,
          y: ((y - box.top) * units.height) / box.height,
        });
      // The stroke reaches 12 canvas pixels out, 8 of the screen's here.
      let inPaint = 0;
      let missed = 0;
      for (let x = box.left - 10; x < box.right + 10; x += 1)
        for (let y = box.top - 10; y < box.bottom + 10; y += 1) {
          // Well inside the paint, clear of its soft edge.
          const within = [-0.5, 0.5].every(
            (step) => paints(x + step, y) && paints(x, y + step),
          );
          if (!within) continue;
          inPaint += 1;
          if (!node.contains(document.elementFromPoint(x, y))) missed += 1;
        }
      return { inPaint, missed };
    });

    expect(pressed?.inPaint).toBeGreaterThan(500);
    expect(pressed?.missed).toBe(0);
  });

  test("a comment being saved says so beside its pin, clear of a Text's words", async ({
    page,
  }) => {
    await open(page);
    const text = await addText(page, { x: 100, y: 480 }, "Launch");
    await draw(page, "rect", [
      { x: 320, y: 450 },
      { x: 440, y: 540 },
    ]);
    for (const [threadId, on] of [
      ["on-text", { noteId: await idOfNode(text) }],
      ["on-rect", { noteId: await idOfNode(markNode(page, "rect")) }],
      ["on-element", { elementId: "name" }],
    ] as const)
      await page.evaluate(
        ([thread, target]) =>
          (window as ProbeWindow).__playProbe?.addSavingComment(thread, target),
        [threadId, on] as const,
      );
    const labelOf = (threadId: string) =>
      pinOf(page, threadId).getByText("Saving");
    const words = await boxOf(text.locator("[data-canvas-note-text]"));

    const beside = await boxOf(labelOf("on-text"));
    const pin = await boxOf(pinOf(page, "on-text"));
    expect(beside.x).toBeGreaterThanOrEqual(pin.x + pin.width);
    expect(beside.x).toBeGreaterThanOrEqual(words.x + words.width);
    // Everything else keeps it on the left.
    for (const threadId of ["on-rect", "on-element"]) {
      const label = await boxOf(labelOf(threadId));
      expect(label.x + label.width).toBeLessThanOrEqual(
        (await boxOf(pinOf(page, threadId))).x,
      );
    }
  });

  // The bar and the corner handles are drawn over and beyond the item, and
  // close as comment mode starts.
  for (const rest of [
    { on: "its colour bar", outlines: 0 },
    { on: "a corner handle", outlines: 0 },
    { on: "the item itself", outlines: 1 },
  ] as const)
    test(`C outlines a note only under the mouse, resting on ${rest.on}`, async ({
      page,
    }) => {
      await open(page);
      // 120 by 60 of the screen, below the boards.
      await page.evaluate(() =>
        (window as ProbeWindow).__playProbe?.addNote("sticky", {
          type: "sticky",
          page: "page",
          x: 100,
          y: 520,
          w: 200,
          h: 100,
          text: "Ship it",
        }),
      );
      const note = page.locator('.react-flow__node[data-id="note:sticky"]');
      await note.click();
      const bar = page.getByRole("toolbar", { name: "Note formatting" });
      await expect(bar).toBeVisible();
      const corner = await centreOf(
        note.locator(".react-flow__resize-control.handle.bottom.right"),
      );
      const points = {
        "its colour bar": await centreOf(bar),
        // The handle's outer side, beyond the item.
        "a corner handle": { x: corner.x + 2, y: corner.y + 2 },
        "the item itself": await centreOf(note),
      };
      const at = points[rest.on];
      await page.mouse.move(at.x, at.y);

      await page.keyboard.press("c");

      await expect(commentsToggle(page)).toHaveAttribute(
        "aria-pressed",
        "true",
      );
      await expect(bar).toBeHidden();
      await expect(outlineOf(note)).toHaveCount(rest.outlines);
    });

  // The band over such a shape is wider than the shape itself.
  for (const mark of ["rect", "oval"] as const)
    test(`a very small ${mark} is still hit on its line, and just outside it`, async ({
      page,
    }) => {
      await open(page);
      await draw(page, mark, [
        { x: 200, y: 500 },
        { x: 207, y: 507 },
      ]);
      const node = markNode(page, mark);
      const noteId = await idOfNode(node);
      const box = await boxOf(node);
      await page.keyboard.press("c");

      for (const x of [box.x + 1, box.x - 4]) {
        await page.mouse.click(x, box.y + box.height / 2);
        await expect
          .poll(() => draftAnchor(page))
          .toMatchObject({ kind: "canvas-point", noteId });
        await page.getByRole("button", { name: "Cancel" }).click();
      }
    });

  // Zoomed in, the head is longer than such a line and wider than the band
  // along it. With no line to follow, the browser draws the head to the right.
  for (const arrow of [
    { called: "a very short arrow", drawn: { x: 0, y: -3 }, behind: "above" },
    { called: "an arrow of no length", drawn: null, behind: "left" },
  ] as const)
    test(`in comment mode the back of the head is still ${arrow.called}`, async ({
      page,
    }) => {
      await open(page);
      await page.getByRole("button", { name: /, zoom$/ }).click();
      await page.getByRole("menuitem", { name: "200%" }).click();
      await expect(
        page.getByRole("button", { name: "200%, zoom" }),
      ).toBeVisible();
      await waitForSettle(page);
      const tip = { x: 400, y: 560 };
      await draw(
        page,
        "arrow",
        arrow.drawn === null
          ? [tip]
          : [{ x: tip.x + arrow.drawn.x, y: tip.y + arrow.drawn.y }, tip],
      );
      const noteId = await idOfNode(markNode(page, "arrow"));
      await page.keyboard.press("c");

      // The head is 32px long here.
      await page.mouse.click(
        arrow.behind === "left" ? tip.x - 27 : tip.x,
        arrow.behind === "above" ? tip.y - 27 : tip.y,
      );

      await expect
        .poll(() => draftAnchor(page))
        .toMatchObject({ kind: "canvas-point", noteId });
    });

  test("a comment's pin follows its item while it is dragged and resized", async ({
    page,
  }) => {
    await open(page);
    await draw(page, "rect", [
      { x: 300, y: 450 },
      { x: 420, y: 540 },
    ]);
    const rect = markNode(page, "rect");
    await addThread(page, await idOfNode(rect), "rect");
    const pin = pinOf(page, "rect");
    const drawn = await boxOf(rect);

    // By its line, and still held.
    await page.mouse.move(301, 500);
    await page.mouse.down();
    await page.mouse.move(401, 560, { steps: 5 });
    await expect
      .poll(async () => (await boxOf(rect)).x - drawn.x)
      .toBeGreaterThan(60);
    await expect.poll(() => distance(pin, rect)).toBeLessThan(2);
    await page.mouse.up();

    const moved = await boxOf(rect);
    const corner = await centreOf(
      rect.locator(".react-flow__resize-control.handle.bottom.right"),
    );
    await page.mouse.move(corner.x, corner.y);
    await page.mouse.down();
    await page.mouse.move(corner.x + 70, corner.y + 30, { steps: 5 });
    await expect
      .poll(async () => (await boxOf(rect)).width - moved.width)
      .toBeGreaterThan(40);
    await expect.poll(() => distance(pin, rect)).toBeLessThan(2);
    await page.mouse.up();
  });

  test("a second comment on an item sits below the first, which stays put", async ({
    page,
  }) => {
    await open(page);
    await draw(page, "rect", [
      { x: 300, y: 450 },
      { x: 420, y: 540 },
    ]);
    const noteId = await idOfNode(markNode(page, "rect"));
    await addThread(page, noteId, "first");
    const alone = await boxOf(pinOf(page, "first"));

    await addThread(page, noteId, "second");

    const first = await boxOf(pinOf(page, "first"));
    const second = await boxOf(pinOf(page, "second"));
    expectAt(first, alone);
    expect(second.x).toBeCloseTo(first.x, 0);
    expect(second.y).toBeGreaterThanOrEqual(first.y + first.height);
  });
});

test("a press on a board lets go of the words selected on it before", async ({
  page,
}) => {
  await open(page);
  const token = board(page, "A").locator('[data-tid="token"]');
  const selected = () => token.evaluate(() => String(getSelection()));
  const at = await pointOnBoard(page, "A", '[data-tid="token"]');
  // With the select tool: pick the element, then drag across its words.
  await page.mouse.click(at.x, at.y);
  await expect(page.locator("[data-canvas-selection-outline]")).toBeVisible();
  await page.mouse.move(at.x - 30, at.y);
  await page.mouse.down();
  await page.mouse.move(at.x + 30, at.y, { steps: 5 });
  await page.mouse.up();
  await expect.poll(selected).not.toBe("");

  await commentsToggle(page).click();
  await page.mouse.click(at.x, at.y);

  await expect(page.getByRole("dialog", { name: "New comment" })).toBeVisible();
  // With nothing selected the page has no words to report at its next
  // scroll or resize, which would move the comment back onto them.
  await expect.poll(selected).toBe("");
  expect(await draftAnchor(page)).toMatchObject({
    kind: "element",
    elementId: "token",
  });
});

test.describe("a comment with words in it, and a press outside its box", () => {
  const WORDS = "half a thought";

  function commentField(page: Page): Locator {
    return page.locator(
      '[data-slot="anchored-draft-popover"] [contenteditable]',
    );
  }

  /** Every question the page asks from here on, each answered "Cancel". */
  function cancelQuestions(page: Page): string[] {
    const asked: string[] = [];
    page.on("dialog", (dialog) => {
      asked.push(dialog.message());
      return dialog.dismiss();
    });
    return asked;
  }

  async function writeInBox(page: Page): Promise<void> {
    await commentField(page).fill(WORDS);
    await expect(commentField(page)).toHaveText(WORDS);
  }

  /** A rectangle and an oval below the boards, and a comment on the first. */
  async function writeOnRectangle(page: Page): Promise<void> {
    await open(page);
    await draw(page, "rect", [
      { x: 100, y: 450 },
      { x: 220, y: 540 },
    ]);
    await draw(page, "oval", [
      { x: 320, y: 450 },
      { x: 440, y: 540 },
    ]);
    await page.keyboard.press("c");
    await page.mouse.click(101, 495);
    await writeInBox(page);
  }

  test("on the canvas's own controls asks nothing, and the press acts", async ({
    page,
  }) => {
    await writeOnRectangle(page);
    const questions = cancelQuestions(page);
    const level = page.getByRole("button", { name: /%, zoom$/ });
    const before = await level.textContent();

    await level.click();
    await page.getByRole("menuitem", { name: /^Zoom in/ }).click();

    await expect(level).not.toHaveText(before ?? "");
    await expect(commentField(page)).toHaveText(WORDS);
    expect(questions).toEqual([]);
  });

  // In comment mode a pick asks for itself. Outside it the box asks at the
  // press, and the canvas must still count as the page.
  for (const outside of [
    {
      on: "another item",
      press: async (page: Page) => {
        const { x, y, height } = await boxOf(markNode(page, "rect"));
        await page.mouse.click(x + 1, y + height / 2);
      },
      untouched: (page: Page) =>
        expect(markNode(page, "rect")).not.toHaveClass(/\bselected\b/),
    },
    {
      on: "blank canvas",
      press: (page: Page) => page.mouse.click(600, 520),
      // A click there lets go of the element, had it got through.
      untouched: (page: Page, element: Point) =>
        expect.poll(() => selectionDistanceFrom(page, element)).toBeLessThan(2),
    },
    {
      on: "blank canvas with the rectangle tool",
      press: async (page: Page) => {
        await page.getByRole("button", { name: "Rectangle (R)" }).click();
        await drag(page, [
          { x: 600, y: 520 },
          { x: 660, y: 580 },
        ]);
      },
      untouched: (page: Page) => expect(markNode(page, "rect")).toHaveCount(1),
    },
  ])
    test(`asks once for a press on ${outside.on} outside comment mode, and Cancel stops it`, async ({
      page,
    }) => {
      await open(page);
      await draw(page, "rect", [
        { x: 100, y: 450 },
        { x: 220, y: 540 },
      ]);
      // The box of a comment opened from a picked element, with the select
      // tool still in hand.
      const element = await pointOnBoard(page, "A", '[data-tid="name"]');
      await page.mouse.click(element.x, element.y);
      await page.getByRole("button", { name: "Comment", exact: true }).click();
      await writeInBox(page);
      const questions = cancelQuestions(page);

      await outside.press(page);
      await nextFrames(page, 3);

      expect(questions).toHaveLength(1);
      await expect(commentField(page)).toHaveText(WORDS);
      await outside.untouched(page, element);
    });

  test("keeps no outline on a board element picked after a comment on a drawn item, once that is cancelled", async ({
    page,
  }) => {
    await writeOnRectangle(page);
    const questions = cancelQuestions(page);
    const element = await pointOnBoard(page, "A", '[data-tid="name"]');

    await page.mouse.click(element.x, element.y);

    await expect.poll(() => questions.length).toBe(1);
    // The item commented on draws its own.
    const outlines = page.locator("[data-canvas-selection-outline].ring-1");
    await expect(outlines).toHaveCount(1);
    await expect(
      markNode(page, "rect").locator("[data-canvas-selection-outline]"),
    ).toHaveCount(1);
  });

  /** The canvas twice, side by side. */
  async function openTwoPanes(page: Page): Promise<Locator> {
    await serveBoardsFromPage(page, "");
    await page.goto(`${fixture("canvas-play")}?twoPanes`);
    await page.waitForFunction(
      () => (window as ProbeWindow).__playProbe?.ready === true,
    );
    return page.locator("[data-fixture-pane]");
  }

  for (const pick of [
    { where: "its own pane", picking: 0 },
    { where: "the other pane", picking: 1 },
  ])
    test(`puts the outline back after a cancelled pick in ${pick.where}, and takes it away with the box`, async ({
      page,
    }) => {
      const panes = await openTwoPanes(page);
      const writing = panes.nth(0);
      const picking = panes.nth(pick.picking);
      for (const pane of pick.picking === 0 ? [writing] : [writing, picking])
        await pane.getByRole("button", { name: "Comments" }).click();
      const element = await pointOnBoard(writing, "A", '[data-tid="name"]');
      await page.mouse.click(element.x, element.y);
      await writeInBox(page);
      const questions: string[] = [];
      let discard = false;
      page.on("dialog", (dialog) => {
        questions.push(dialog.message());
        return discard ? dialog.accept() : dialog.dismiss();
      });
      const commented = await pointOnBoard(picking, "A", '[data-tid="name"]');
      const other = await pointOnBoard(picking, "A", '[data-tid="token"]');

      await page.mouse.click(other.x, other.y);

      await expect.poll(() => questions.length).toBe(1);
      await expect
        .poll(() => selectionDistanceFrom(picking, commented))
        .toBeLessThan(2);

      discard = true;
      await page.getByRole("button", { name: "Cancel" }).click();

      await expect.poll(() => questions.length).toBe(2);
      await expect(commentField(page)).toHaveCount(0);
      await expect(
        page.locator("[data-canvas-selection-outline].ring-1"),
      ).toHaveCount(0);
    });

  test("asks nothing for a press in another pane that shows the canvas, and the press acts there", async ({
    page,
  }) => {
    const panes = await openTwoPanes(page);
    // Below the boards, in both panes.
    await page.evaluate(() =>
      (window as ProbeWindow).__playProbe?.addNote("sticky", {
        type: "sticky",
        page: "page",
        x: 100,
        y: 620,
        w: 400,
        h: 300,
        text: "Ship it",
      }),
    );
    const noteIn = (pane: number) =>
      panes.nth(pane).locator('.react-flow__node[data-id="note:sticky"]');
    await panes.nth(0).getByRole("button", { name: "Comments" }).click();
    await noteIn(0).click();
    await writeInBox(page);
    const questions = cancelQuestions(page);

    // The note's lower right corner, clear of the box in the first pane.
    const other = await boxOf(noteIn(1));
    await page.mouse.click(
      other.x + other.width - 5,
      other.y + other.height - 5,
    );

    await expect(noteIn(1)).toHaveClass(/\bselected\b/);
    await expect(commentField(page)).toHaveText(WORDS);
    expect(questions).toEqual([]);
  });
});

test.describe("a press that leaves the comment box open keeps the keyboard in it", () => {
  const COMMENT_BOX = '[data-slot="anchored-draft-popover"] [contenteditable]';

  /** The letter typed after the press goes where the caret was left. */
  async function expectStillTyping(page: Page): Promise<void> {
    await expectTypingAtCaret(page, page.locator(COMMENT_BOX));
    // Outside the box, "c" is the shortcut that leaves comment mode.
    await expect(commentsToggle(page)).toHaveAttribute("aria-pressed", "true");
  }

  /** Two items below the boards, with a comment box open on the first. */
  async function commentOnRectangle(page: Page): Promise<void> {
    await open(page);
    await draw(page, "rect", [
      { x: 100, y: 450 },
      { x: 220, y: 540 },
    ]);
    await draw(page, "oval", [
      { x: 320, y: 450 },
      { x: 440, y: 540 },
    ]);
    await page.keyboard.press("c");
    await page.mouse.click(101, 495);
    await typeAndStepBack(page, page.locator(COMMENT_BOX));
  }

  test("after another click on the item commented on", async ({ page }) => {
    await commentOnRectangle(page);

    // Its top line; the box stands below the first click.
    await page.mouse.click(160, 451);

    await expectStillTyping(page);
  });

  for (const press of [
    { on: "another item", at: { x: 321, y: 495 } },
    { on: "blank canvas", at: { x: 600, y: 520 } },
  ])
    test(`after declining to discard it for a comment on ${press.on}`, async ({
      page,
    }) => {
      const questions: string[] = [];
      page.on("dialog", (dialog) => {
        questions.push(dialog.message());
        return dialog.dismiss();
      });
      await commentOnRectangle(page);

      await page.mouse.click(press.at.x, press.at.y);

      await expectStillTyping(page);
      expect(questions).toHaveLength(1);
    });

  test("after another press on the board element commented on", async ({
    page,
  }) => {
    await open(page);
    await commentsToggle(page).click();
    const element = await pointOnBoard(page, "A", '[data-tid="name"]');
    await page.mouse.click(element.x, element.y);
    await typeAndStepBack(page, page.locator(COMMENT_BOX));

    await page.mouse.click(element.x, element.y);

    await expectStillTyping(page);
  });

  // The box is a dialog: a press on a part of it that is no control focuses
  // the dialog itself.
  for (const part of [
    "its title",
    "its padding",
    "the space beside its buttons",
  ] as const)
    test(`after a press on ${part}`, async ({ page }) => {
      await commentOnRectangle(page);
      const dialog = page.getByRole("dialog", { name: "New comment" });
      const box = await boxOf(dialog);
      const title = await boxOf(dialog.getByText("rectangle", { exact: true }));
      const buttons = await boxOf(
        dialog.getByRole("button", { name: "Cancel" }),
      );
      const points = {
        "its title": { x: title.x + 4, y: title.y + title.height / 2 },
        "its padding": { x: box.x + 3, y: box.y + box.height / 2 },
        "the space beside its buttons": {
          x: box.x + 30,
          y: buttons.y + buttons.height / 2,
        },
      };

      await page.mouse.click(points[part].x, points[part].y);

      await expectStillTyping(page);
    });

  // Only the box's own focus is passed on to the field, never its buttons'.
  test("and Tab still goes from the field to its buttons", async ({ page }) => {
    await commentOnRectangle(page);

    await page.keyboard.press("Tab");

    await expect(page.getByRole("button", { name: "Cancel" })).toBeFocused();
  });
});
