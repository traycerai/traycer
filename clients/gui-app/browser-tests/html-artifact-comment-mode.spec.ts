import { expect, test, type Locator, type Page } from "@playwright/test";

import { centreOf, fixture, nextFrames } from "./support/fixtures.ts";

// Turning Comments on used to swap the served document, which reloaded the
// page, and a shield over the frame then ate scroll. The page now stays
// loaded: the tool is a message. Layout and input are what decide that, so
// this drives the real comment surface through a real composed document.
//
// The page lives in a sandboxed frame with an opaque origin. Playwright's
// frame locators read it over the browser's debugging channel.

test.use({ viewport: { width: 900, height: 700 }, actionTimeout: 10_000 });

const FRAME_TITLE = "Comment page";
/** Ctrl-wheel pixels that take the zoom script from 100% to 150%. */
const ZOOM_TO_150_DELTA = -Math.round(Math.log(1.5) / 0.005);

interface CommentModeProbe {
  readonly serve: (url: string) => Promise<{
    readonly status: number;
    readonly mediaType: string;
    readonly base64: string;
  }>;
  readonly revealThread: (threadId: string) => void;
  readonly lastThreadId: () => string | null;
}
interface ProbeWindow extends Window {
  __commentModeProbe?: CommentModeProbe;
}

interface Box {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

interface PageMemory {
  readonly loadId: string;
  readonly scrollY: number;
  readonly counter: string;
  readonly touch: string;
  readonly folded: boolean;
  readonly note: string;
  readonly zoom: string;
  readonly escaped: string;
}

function frameElement(page: Page): Locator {
  return page.locator(`iframe[title="${FRAME_TITLE}"]`);
}

function pageFrame(page: Page) {
  return page.frameLocator(`iframe[title="${FRAME_TITLE}"]`);
}

function commentsButton(page: Page): Locator {
  return page.getByRole("button", { name: "Comments" });
}

function zoomReadout(page: Page): Locator {
  return page.getByRole("textbox", { name: "Zoom level" });
}

async function boxOf(locator: Locator): Promise<Box> {
  const box = await locator.boundingBox();
  if (box === null) throw new Error("no layout box");
  return box;
}

async function serveArtifactFromPage(page: Page): Promise<void> {
  await page.route(
    /^https:\/\/artifact-[^/]+\.traycer-artifact\.invalid\//,
    async (route) => {
      const served = await page.evaluate(
        (url) => (window as ProbeWindow).__commentModeProbe?.serve(url),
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
  await openFrom(page, "computer");
}

async function openFrom(
  page: Page,
  server: "computer" | "cloud",
): Promise<void> {
  await serveArtifactFromPage(page);
  await page.goto(`${fixture("html-artifact-comment-mode")}?server=${server}`);
  await expect(pageFrame(page).locator("#counter")).toHaveText("count 0");
  await expect(commentsButton(page)).toHaveAttribute("aria-pressed", "false");
  await expect(zoomReadout(page)).toHaveValue("100%");
}

async function setComments(page: Page, on: boolean): Promise<void> {
  const button = commentsButton(page);
  if ((await button.getAttribute("aria-pressed")) === "true") {
    if (!on) await button.click();
  } else if (on) {
    await button.click();
  }
  await expect(button).toHaveAttribute("aria-pressed", on ? "true" : "false");
}

async function memory(page: Page): Promise<PageMemory> {
  return pageFrame(page)
    .locator("html")
    .evaluate((html) => {
      const document = html.ownerDocument;
      const note = document.querySelector("#note");
      const fold = document.querySelector("#fold");
      return {
        loadId: html.dataset.loadId ?? "",
        scrollY: document.defaultView?.scrollY ?? -1,
        counter: document.querySelector("#counter")?.textContent ?? "",
        touch: document.querySelector("#touch")?.textContent ?? "",
        folded: fold instanceof HTMLDetailsElement && fold.open,
        note: note instanceof HTMLInputElement ? note.value : "",
        zoom: document.body.style.zoom,
        escaped: html.dataset.escaped ?? "",
      };
    });
}

/** The element's border box in the test page's coordinates. */
async function elementBoxInPage(page: Page, selector: string): Promise<Box> {
  const frameBox = await boxOf(frameElement(page));
  const inner = await pageFrame(page)
    .locator(selector)
    .evaluate((element) => {
      const rect = element.getBoundingClientRect();
      return {
        x: rect.x,
        y: rect.y,
        width: rect.width,
        height: rect.height,
      };
    });
  return {
    x: frameBox.x + inner.x,
    y: frameBox.y + inner.y,
    width: inner.width,
    height: inner.height,
  };
}

/** The hover rectangle. It is the outline without the selection's ring. */
function hoverOutline(page: Page): Locator {
  return page.locator("[data-canvas-selection-outline]:not(.ring-1)");
}

/** The picked element's rectangle. Emphasis is the ring class. */
function selectionOutline(page: Page): Locator {
  return page.locator("[data-canvas-selection-outline].ring-1");
}

/** Largest edge `marker` misses the element's mapped box by. */
async function markerDelta(
  page: Page,
  marker: Locator,
  selector: string,
): Promise<number> {
  if ((await marker.count()) !== 1) return Number.POSITIVE_INFINITY;
  const box = await marker.boundingBox();
  if (box === null) return Number.POSITIVE_INFINITY;
  const target = await elementBoxInPage(page, selector);
  return Math.max(
    Math.abs(box.x - target.x),
    Math.abs(box.y - target.y),
    Math.abs(box.width - target.width),
    Math.abs(box.height - target.height),
  );
}

/** Center of the element's border box, in the test page's coordinates. */
async function elementCenter(
  page: Page,
  selector: string,
): Promise<{ x: number; y: number }> {
  const box = await elementBoxInPage(page, selector);
  return {
    x: Math.round(box.x + box.width / 2),
    y: Math.round(box.y + box.height / 2),
  };
}

/**
 * A wheel keeps moving the page after the event returns, and a box read
 * during that animation is stale by the time the outline is drawn. Wait
 * until scroll and zoom hold for three frames, then measure.
 */
async function scrollSettled(page: Page): Promise<void> {
  const read = async (): Promise<string> => {
    const now = await memory(page);
    return `${String(now.scrollY)}\0${now.zoom}`;
  };
  let previous = await read();
  let held = 0;
  await expect
    .poll(
      async () => {
        await nextFrames(page, 1);
        const next = await read();
        held = next === previous ? held + 1 : 0;
        previous = next;
        return held;
      },
      { intervals: [0], timeout: 5_000 },
    )
    .toBeGreaterThanOrEqual(3);
}

/**
 * Moves about the element's centre until its outline is there. Chrome gives a
 * move to the app, not to the page in the frame, while it has not drawn that
 * page yet, and nothing repeats the move for the page.
 */
async function hoverElement(page: Page, selector: string): Promise<void> {
  const center = await elementCenter(page, selector);
  let moves = 0;
  await expect
    .poll(async () => {
      const missedBy = await markerDelta(page, hoverOutline(page), selector);
      if (missedBy > 2) {
        await page.mouse.move(center.x + (moves % 2), center.y);
        moves += 1;
      }
      return missedBy;
    })
    .toBeLessThanOrEqual(2);
}

/**
 * Resolves once the page in the frame has been drawn. Until then Chrome drops
 * a click sent to its place on the screen, or gives it to the page before it.
 * The page's elements and its script can be there well before that.
 */
async function pageDrawn(page: Page): Promise<void> {
  await pageFrame(page)
    .locator("html")
    .evaluate(
      () =>
        new Promise<void>((resolve) => {
          const observer = new PerformanceObserver(() => {
            observer.disconnect();
            resolve();
          });
          observer.observe({ type: "paint", buffered: true });
        }),
    );
}

async function clickInPage(page: Page, selector: string): Promise<void> {
  await pageDrawn(page);
  const center = await elementCenter(page, selector);
  await page.mouse.click(center.x, center.y);
}

/** Playwright's box of the element sits fully inside the iframe. */
async function boxInsideFrame(page: Page, selector: string): Promise<boolean> {
  const frameBox = await boxOf(frameElement(page));
  const target = await pageFrame(page).locator(selector).boundingBox();
  if (target === null) return false;
  return (
    target.y >= frameBox.y &&
    target.y + target.height <= frameBox.y + frameBox.height &&
    target.x >= frameBox.x &&
    target.x + target.width <= frameBox.x + frameBox.width
  );
}

async function pointInFrame(page: Page): Promise<{ x: number; y: number }> {
  const frameBox = await boxOf(frameElement(page));
  return {
    x: Math.round(frameBox.x + frameBox.width / 2),
    y: Math.round(frameBox.y + frameBox.height / 2),
  };
}

async function wheelOnPage(page: Page, deltaY: number): Promise<void> {
  const point = await pointInFrame(page);
  await page.mouse.move(point.x, point.y);
  await page.mouse.wheel(0, deltaY);
  await scrollSettled(page);
}

async function clickZoom(
  page: Page,
  name: "Zoom in" | "Zoom out",
): Promise<void> {
  await page.getByRole("button", { name }).click();
  await scrollSettled(page);
}

/**
 * Scroll the page far enough to see the selection move, and keep the element
 * fully inside the frame. The outline is clipped to the frame, so a box that
 * hangs off the edge no longer matches the element's own rectangle.
 */
async function wheelSelectionFollows(
  page: Page,
  selector: string,
): Promise<void> {
  const frameBox = await boxOf(frameElement(page));
  const before = await elementBoxInPage(page, selector);
  const roomAbove = before.y - frameBox.y;
  const roomBelow = frameBox.y + frameBox.height - (before.y + before.height);
  const delta =
    roomBelow > roomAbove
      ? -Math.min(180, Math.floor(roomBelow - 24))
      : Math.min(180, Math.floor(roomAbove - 24));
  await wheelOnPage(page, delta);
  await expect
    .poll(async () => {
      const moved = await elementBoxInPage(page, selector);
      const shifted =
        delta < 0 ? moved.y > before.y + 20 : moved.y < before.y - 20;
      return (
        shifted &&
        (await markerDelta(page, selectionOutline(page), selector)) <= 2
      );
    })
    .toBe(true);
}

/** Wheel until the element's box sits inside the frame, clear of the edges. */
async function wheelUntilInside(page: Page, selector: string): Promise<void> {
  for (let attempt = 0; attempt < 40; attempt += 1) {
    const frameBox = await boxOf(frameElement(page));
    const target = await elementBoxInPage(page, selector);
    const margin = 32;
    if (
      target.y >= frameBox.y + margin &&
      target.y + target.height <= frameBox.y + frameBox.height - margin &&
      target.x >= frameBox.x &&
      target.x + target.width <= frameBox.x + frameBox.width
    )
      return;
    const delta =
      target.y + target.height / 2 < frameBox.y + frameBox.height / 2
        ? -240
        : 240;
    await wheelOnPage(page, delta);
  }
  throw new Error(`${selector} never scrolled into the frame`);
}

/** Wheel back toward the top. A reload is not how the controls are reached. */
async function wheelUntilScrollAtMost(
  page: Page,
  limit: number,
): Promise<void> {
  for (let attempt = 0; attempt < 30; attempt += 1) {
    if ((await memory(page)).scrollY <= limit) return;
    await wheelOnPage(page, -480);
  }
  throw new Error(`scrollY stayed ${(await memory(page)).scrollY}`);
}

/** Wheel down until the element's top has passed the top of the frame. */
async function wheelUntilTopAboveFrame(
  page: Page,
  selector: string,
): Promise<void> {
  for (let attempt = 0; attempt < 40; attempt += 1) {
    const frameBox = await boxOf(frameElement(page));
    if ((await elementBoxInPage(page, selector)).y < frameBox.y) return;
    await wheelOnPage(page, 480);
  }
  throw new Error(`${selector} never scrolled past the top of the frame`);
}

/**
 * One Chrome touch gesture on one CDP session. Touch state is per session:
 * an end sent on a fresh session is rejected, because that session never saw
 * the start.
 */
async function withTouch(
  page: Page,
  run: (
    send: (
      type: "touchStart" | "touchMove" | "touchEnd",
      touchPoints: readonly { x: number; y: number }[],
    ) => Promise<void>,
  ) => Promise<void>,
): Promise<void> {
  const cdp = await page.context().newCDPSession(page);
  try {
    await run(async (type, touchPoints) => {
      await cdp.send("Input.dispatchTouchEvent", {
        type,
        touchPoints: touchPoints.map((point) => ({
          x: Math.round(point.x),
          y: Math.round(point.y),
        })),
      });
    });
  } finally {
    await cdp.detach();
  }
}

test("comment mode keeps the loaded page, and reading still reaches it", async ({
  page,
}) => {
  await open(page);
  await clickInPage(page, "#counter");
  await expect(pageFrame(page).locator("#counter")).toHaveText("count 1");
  await clickInPage(page, "#fold-summary");
  await expect(pageFrame(page).locator("#fold")).toHaveJSProperty("open", true);
  await clickInPage(page, "#note");
  await page.keyboard.type("kept");
  await wheelOnPage(page, 360);
  await clickZoom(page, "Zoom in");
  await expect(zoomReadout(page)).toHaveValue("120%");
  await frameElement(page).evaluate((frame) => {
    frame.dataset.traycerFrame = "mounted";
  });
  const before = await memory(page);
  expect(before.scrollY).toBeGreaterThan(0);
  expect(before.note).toBe("kept");
  expect(before.zoom).toBe("1.2");

  await setComments(page, true);
  await nextFrames(page, 5);
  expect(await memory(page)).toEqual(before);
  await expect(frameElement(page)).toHaveAttribute(
    "data-traycer-frame",
    "mounted",
  );

  await setComments(page, false);
  await nextFrames(page, 5);
  expect(await memory(page)).toEqual(before);

  // The checks above hold the scrolled page. Wheel back, the way a reader
  // would, so the click and Escape land on the controls and not on empty
  // space where they used to be.
  await wheelUntilScrollAtMost(page, 1);
  expect(await boxInsideFrame(page, "#counter")).toBe(true);
  await clickInPage(page, "#counter");
  await expect(pageFrame(page).locator("#counter")).toHaveText("count 2");
  await clickInPage(page, "#note");
  await page.keyboard.press("Escape");
  await expect
    .poll(async () => (await memory(page)).escaped)
    .toBe(String(Number(before.escaped) + 1));
  expect((await memory(page)).loadId).toBe(before.loadId);
});

test("zoom and wheel scroll keep working while Comments is on", async ({
  page,
}) => {
  await open(page);
  await setComments(page, true);

  await clickZoom(page, "Zoom in");
  await expect(zoomReadout(page)).toHaveValue("120%");
  await clickZoom(page, "Zoom out");
  await expect(zoomReadout(page)).toHaveValue("100%");

  await page.keyboard.down("Control");
  await wheelOnPage(page, ZOOM_TO_150_DELTA);
  await page.keyboard.up("Control");
  await expect(zoomReadout(page)).toHaveValue("150%");

  await clickZoom(page, "Zoom out");
  await expect(zoomReadout(page)).not.toHaveValue("150%");
  const scrolled = (await memory(page)).scrollY;
  await wheelOnPage(page, 480);
  await expect
    .poll(async () => (await memory(page)).scrollY)
    .toBeGreaterThan(scrolled + 40);
});

async function pinOffset(page: Page, selector: string): Promise<number> {
  // The deep section's own pin. Its number follows document order, so it is
  // not the comment labelled 1 once another thread sits above it.
  const pinBox = await pin(page, "thread-deep").boundingBox();
  if (pinBox === null) return Number.POSITIVE_INFINITY;
  const target = await elementBoxInPage(page, selector);
  // The pin hangs off the element's top-right: its right edge on the
  // element's right edge, its top on the element's top.
  return Math.max(
    Math.abs(pinBox.x + pinBox.width - (target.x + target.width)),
    Math.abs(pinBox.y - target.y),
  );
}

/**
 * Centre of the zoom script's vertical thumb, in the test page's coordinates.
 * The thumb is in a closed shadow root, so this is the script's own formula:
 * the track starts below the page inset, and the button sits 3px from the
 * right and 6px from the top.
 */
async function verticalThumbCentre(
  page: Page,
): Promise<{ x: number; y: number }> {
  const frameBox = await boxOf(frameElement(page));
  const inner = await pageFrame(page)
    .locator("html")
    .evaluate((html) => {
      const view = html.ownerDocument.defaultView;
      const root = html.ownerDocument.scrollingElement;
      if (view === null || root === null) return null;
      const start =
        Number.parseFloat(
          view
            .getComputedStyle(html)
            .getPropertyValue("--traycer-page-inset-top"),
        ) || 0;
      const track = view.innerHeight - 12 - start;
      const length = Math.min(
        track,
        Math.max(28, (view.innerHeight / root.scrollHeight) * track),
      );
      const offset =
        start +
        (root.scrollTop / (root.scrollHeight - view.innerHeight)) *
          (track - length);
      return {
        x: view.innerWidth - 5.5,
        y: 6 + offset + length / 2,
      };
    });
  if (inner === null) throw new Error("no scrollbar thumb");
  return { x: frameBox.x + inner.x, y: frameBox.y + inner.y };
}

test("the scrollbar thumb still scrolls while Comments is on", async ({
  page,
}) => {
  await open(page);
  await setComments(page, true);
  // The thumb starts under the zoom chip. One wheel puts it below that chip.
  await wheelOnPage(page, 480);
  const before = (await memory(page)).scrollY;
  const thumb = await verticalThumbCentre(page);
  await page.mouse.move(thumb.x - 30, thumb.y);
  await page.mouse.move(thumb.x, thumb.y);
  await nextFrames(page, 2);
  await page.mouse.down();
  for (let step = 1; step <= 5; step += 1)
    await page.mouse.move(thumb.x, thumb.y + (100 * step) / 5);
  await page.mouse.up();
  await scrollSettled(page);

  expect((await memory(page)).scrollY).toBeGreaterThan(before + 100);
  await expect(
    page.getByRole("button", { name: "Comment", exact: true }),
  ).toHaveCount(0);
  await expect(selectionOutline(page)).toHaveCount(0);
});

test("a deep element can be hovered and picked, and the selection follows scroll and zoom", async ({
  page,
}) => {
  await open(page);
  await setComments(page, true);
  await wheelUntilInside(page, "#deep");
  await hoverElement(page, "#deep");
  await expect.poll(() => pinOffset(page, "#deep")).toBeLessThanOrEqual(4);

  await clickInPage(page, "#deep");
  await expect
    .poll(() => markerDelta(page, selectionOutline(page), "#deep"))
    .toBeLessThanOrEqual(2);

  await wheelSelectionFollows(page, "#deep");

  // Zoom after the pick. The selection was made at 100%, so this checks that
  // the box is measured again, not that a new hit test lands. The selection
  // ring is measured on its own, so a hover rectangle under the wheel does
  // not count as a second answer.
  await page.keyboard.down("Control");
  await wheelOnPage(page, ZOOM_TO_150_DELTA);
  await page.keyboard.up("Control");
  await expect(zoomReadout(page)).toHaveValue("150%");
  await wheelUntilInside(page, "#deep");
  await expect
    .poll(() => markerDelta(page, selectionOutline(page), "#deep"))
    .toBeLessThanOrEqual(2);
  await expect.poll(() => pinOffset(page, "#deep")).toBeLessThanOrEqual(4);
  await wheelSelectionFollows(page, "#deep");
});

test("at 150% zoom a hover and a pick land on the element under the pointer", async ({
  page,
}) => {
  await open(page);
  await setComments(page, true);
  await page.keyboard.down("Control");
  await wheelOnPage(page, ZOOM_TO_150_DELTA);
  await page.keyboard.up("Control");
  await expect(zoomReadout(page)).toHaveValue("150%");

  // A row is 21px tall at 150%, so a hit test off by more than about 10px
  // outlines and picks the row next to it.
  await wheelUntilInside(page, "#row-3");
  await hoverElement(page, "#row-3");

  await clickInPage(page, "#row-3");
  await expect
    .poll(() => markerDelta(page, selectionOutline(page), "#row-3"))
    .toBeLessThanOrEqual(2);

  await wheelSelectionFollows(page, "#row-3");
});

test("comment mode picks instead of activating the page, while a pinch still zooms", async ({
  page,
}) => {
  await open(page);
  const before = await memory(page);
  await setComments(page, true);

  await clickInPage(page, "#counter");
  await clickInPage(page, "#away");
  await nextFrames(page, 5);
  const afterClicks = await memory(page);
  expect(afterClicks.counter).toBe("count 0");
  expect(afterClicks.loadId).toBe(before.loadId);
  await expect(pageFrame(page).locator("#away")).toBeVisible();
  await expect(page.getByText("This page is not in the artifact.")).toHaveCount(
    0,
  );

  const touch = await centreOf(pageFrame(page).locator("#touch"));
  await withTouch(page, async (send) => {
    await send("touchStart", [touch]);
    await send("touchEnd", []);
  });
  await nextFrames(page, 5);
  expect((await memory(page)).touch).toBe("touch 0");

  const center = await pointInFrame(page);
  const spread = (distance: number) => [
    { x: center.x - distance / 2, y: center.y },
    { x: center.x + distance / 2, y: center.y },
  ];
  await withTouch(page, async (send) => {
    await send("touchStart", spread(80));
    for (let step = 1; step <= 6; step += 1)
      await send("touchMove", spread(80 + (160 * step) / 6));
    await send("touchEnd", []);
  });
  await expect
    .poll(async () => (await memory(page)).zoom)
    .not.toBe(before.zoom);
  await scrollSettled(page);

  const scrolled = (await memory(page)).scrollY;
  const from = { x: center.x, y: center.y + 80 };
  const to = { x: center.x, y: center.y - 120 };
  await withTouch(page, async (send) => {
    await send("touchStart", [from]);
    for (let step = 1; step <= 8; step += 1) {
      const t = step / 8;
      await send("touchMove", [
        { x: from.x + (to.x - from.x) * t, y: from.y + (to.y - from.y) * t },
      ]);
    }
    await send("touchEnd", []);
  });
  await expect
    .poll(async () => (await memory(page)).scrollY, { timeout: 3_000 })
    .toBeGreaterThan(scrolled + 20);
});

test("a pointer resting on the page gets its hover outline when Comments turns on", async ({
  page,
}) => {
  await open(page);
  const counter = pageFrame(page).locator("#counter");
  await expect(counter).toBeVisible();

  const rest = await centreOf(counter);
  await page.mouse.move(rest.x, rest.y);
  await expect(hoverOutline(page)).toHaveCount(0);

  // The keyboard turns Comments on: any pointer action would move the pointer.
  await commentsButton(page).focus();
  await page.keyboard.press("Enter");
  await expect(commentsButton(page)).toHaveAttribute("aria-pressed", "true");

  await expect(hoverOutline(page)).toBeVisible();
});

const MISSING = "This page is not in the artifact.";
const UNREACHABLE = "Couldn't load this page from its host.";

function pin(page: Page, threadId: string): Locator {
  return page.locator(`[data-comment-pin="${threadId}"]`);
}

async function postedThreadId(page: Page): Promise<string> {
  const threadId = await page.evaluate(() => {
    const probe = (window as ProbeWindow).__commentModeProbe;
    if (probe === undefined) throw new Error("no comment-mode probe");
    return probe.lastThreadId();
  });
  if (threadId === null) throw new Error("no comment was created");
  return threadId;
}

/** Hover, pick, and post. The pin is the comment's, and the document is the one already loaded. */
async function commentOn(page: Page, selector: string): Promise<string> {
  const loaded = (await memory(page)).loadId;
  const threadId = await postCommentOn(page, selector);
  expect((await memory(page)).loadId).toBe(loaded);
  return threadId;
}

/** Hover, pick, and post with one press. */
async function postCommentOn(page: Page, selector: string): Promise<string> {
  await hoverElement(page, selector);
  await clickInPage(page, selector);
  const dialog = page.getByRole("dialog", { name: "New comment" });
  await expect(dialog).toBeVisible();
  await dialog
    .locator('[contenteditable="true"]')
    .fill("A note on this element");
  await dialog.getByRole("button", { name: "Comment", exact: true }).click();
  await expect(dialog).toHaveCount(0);
  const threadId = await postedThreadId(page);
  await expect(pin(page, threadId)).toBeVisible();
  return threadId;
}

async function expectOnlyPin(
  page: Page,
  shown: string,
  hidden: string,
): Promise<void> {
  await expect(pin(page, shown)).toBeVisible();
  await expect(pin(page, hidden)).toHaveCount(0);
}

test("discarding a comment takes its element's outline with the box, and Comments stays on", async ({
  page,
}) => {
  const questions: string[] = [];
  page.on("dialog", (dialog) => {
    questions.push(dialog.message());
    return dialog.accept();
  });
  await open(page);
  await setComments(page, true);
  await clickInPage(page, "#counter");
  const box = page.getByRole("dialog", { name: "New comment" });
  await box.locator('[contenteditable="true"]').fill("a few typed words");
  await expect(selectionOutline(page)).toHaveCount(1);

  await page.keyboard.press("Escape");

  await expect(box).toHaveCount(0);
  expect(questions).toEqual([
    "Discard this comment draft? Unsaved text will be lost.",
  ]);
  await expect(selectionOutline(page)).toHaveCount(0);
  await expect(commentsButton(page)).toHaveAttribute("aria-pressed", "true");
});

test("a comment on the entry page is adopted without reloading it", async ({
  page,
}) => {
  await open(page);
  await setComments(page, true);

  await commentOn(page, "#fresh");
  // The seeded entry pin sits at the top of the page, so it is on screen
  // without scrolling down to the deep section.
  await expect(pin(page, "thread-top")).toBeVisible();
});

// Which comes first differs between servers and, on Traycer cloud, from one
// time to the next: the answer with the new id, or the page that has it.
for (const server of ["computer", "cloud"] as const)
  test(`comments on elements with no id are saved at the first press when a ${server} serves the page`, async ({
    page,
  }) => {
    await openFrom(page, server);
    await setComments(page, true);
    const loaded = (await memory(page)).loadId;

    const first = await postCommentOn(page, "#fresh");
    const second = await postCommentOn(page, "#fold-summary");

    await expect(pin(page, first)).toBeVisible();
    expect(second).not.toBe(first);
    expect((await memory(page)).loadId === loaded).toBe(server === "computer");
  });

test("each page shows only its own pins, and Back and Home keep that", async ({
  page,
}) => {
  await open(page);
  await setComments(page, true);
  await expectOnlyPin(page, "thread-top", "thread-marked");

  // Comment mode takes the click, so the link is followed with the tool off.
  await setComments(page, false);
  await clickInPage(page, "#detail");
  await expect(pageFrame(page).locator("#marked")).toBeVisible();
  await setComments(page, true);
  await expectOnlyPin(page, "thread-marked", "thread-top");

  await page.getByRole("button", { name: "Back" }).click();
  await expect(pageFrame(page).locator("#counter")).toBeVisible();
  await expect(pageFrame(page).locator("#marked")).toHaveCount(0);
  await expectOnlyPin(page, "thread-top", "thread-marked");

  await setComments(page, false);
  await clickInPage(page, "#detail");
  await expect(pageFrame(page).locator("#marked")).toBeVisible();
  await setComments(page, true);
  await page.getByRole("button", { name: "Home" }).click();
  await expect(pageFrame(page).locator("#counter")).toBeVisible();
  await expect(pageFrame(page).locator("#marked")).toHaveCount(0);
  await expectOnlyPin(page, "thread-top", "thread-marked");
});

test("a comment stamped on the other page is still there after Home and the link back", async ({
  page,
}) => {
  await open(page);
  await clickInPage(page, "#detail");
  await expect(pageFrame(page).locator("#marked")).toBeVisible();
  await setComments(page, true);
  const threadId = await commentOn(page, "#fresh");
  const stamped = (await memory(page)).loadId;

  await page.getByRole("button", { name: "Home" }).click();
  await expect(pageFrame(page).locator("#marked")).toHaveCount(0);
  await expect(pageFrame(page).locator("#counter")).toBeVisible();
  await expect(pin(page, threadId)).toHaveCount(0);

  await setComments(page, false);
  await clickInPage(page, "#detail");
  await expect(pageFrame(page).locator("#marked")).toBeVisible();
  await setComments(page, true);

  expect((await memory(page)).loadId).not.toBe(stamped);
  await expect(pageFrame(page).locator("#fresh")).toHaveAttribute(
    "data-tid",
    /.+/,
  );
  await expect(pin(page, threadId)).toBeVisible();
  await expect(pin(page, "thread-deep")).toHaveCount(0);
});

test("revealing a thread on the other page opens it and Back returns", async ({
  page,
}) => {
  await open(page);
  await page.evaluate(() => {
    const probe = (window as ProbeWindow).__commentModeProbe;
    if (probe === undefined) throw new Error("no comment-mode probe");
    probe.revealThread("thread-marked");
  });

  await expect(commentsButton(page)).toHaveAttribute("aria-pressed", "true");
  await expect(pageFrame(page).locator("#marked")).toBeVisible();
  await expect
    .poll(() => markerDelta(page, selectionOutline(page), "#marked"))
    .toBeLessThanOrEqual(2);

  await page.getByRole("button", { name: "Back" }).click();
  await expect(pageFrame(page).locator("#counter")).toBeVisible();
  await expect(pageFrame(page).locator("#marked")).toHaveCount(0);
  await expect(commentsButton(page)).toHaveAttribute("aria-pressed", "true");
});

async function revealThread(page: Page, threadId: string): Promise<void> {
  await page.evaluate((id) => {
    const probe = (window as ProbeWindow).__commentModeProbe;
    if (probe === undefined) throw new Error("no comment-mode probe");
    probe.revealThread(id);
  }, threadId);
}

/**
 * Whether the quoted text itself can be seen: inside the frame's viewport, and
 * inside the box of the block it is in, which may scroll its own text.
 */
async function quoteInView(
  page: Page,
  block: string,
  quote: string,
): Promise<boolean> {
  return pageFrame(page)
    .locator(block)
    .evaluate((element, text) => {
      const document = element.ownerDocument;
      const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        const at = node.textContent?.indexOf(text) ?? -1;
        if (at === -1) continue;
        const range = document.createRange();
        range.setStart(node, at);
        range.setEnd(node, at + text.length);
        const quoted = range.getBoundingClientRect();
        const view = document.documentElement;
        const around = element.getBoundingClientRect();
        return (
          quoted.top >= Math.max(0, around.top) &&
          quoted.left >= Math.max(0, around.left) &&
          quoted.bottom <= Math.min(view.clientHeight, around.bottom) &&
          quoted.right <= Math.min(view.clientWidth, around.right)
        );
      }
      throw new Error(`the page has no text ${text}`);
    }, quote);
}

/** A pin's box sits inside the frame's. */
async function pinInsideFrame(page: Page, threadId: string): Promise<boolean> {
  const frameBox = await boxOf(frameElement(page));
  const box = await pin(page, threadId).boundingBox();
  return (
    box !== null &&
    box.x >= frameBox.x &&
    box.y >= frameBox.y &&
    box.x + box.width <= frameBox.x + frameBox.width &&
    box.y + box.height <= frameBox.y + frameBox.height
  );
}

const QUOTE_CASES = [
  {
    claim: "near the start of a block several windows tall",
    threadId: "thread-quote-early",
    block: "#tall-log",
    quote: "amber token",
  },
  {
    claim: "near the end of a block several windows tall",
    threadId: "thread-quote-late",
    block: "#tall-log",
    quote: "cobalt token",
  },
  {
    claim: "in the middle of a block that scrolls its own text",
    threadId: "thread-quote-inner",
    block: "#own-scroll",
    quote: "olive token",
  },
];

for (const { claim, threadId, block, quote } of QUOTE_CASES) {
  test(`opening a comment on a quote ${claim} brings the quote into view`, async ({
    page,
  }) => {
    await open(page);
    await revealThread(page, "thread-quotes-top");
    await expect(pageFrame(page).locator("#quotes-top")).toBeInViewport();
    await pageDrawn(page);
    expect(await quoteInView(page, block, quote)).toBe(false);

    await revealThread(page, threadId);

    await expect.poll(() => quoteInView(page, block, quote)).toBe(true);
    await expect(pin(page, threadId)).toBeVisible();
    await expect.poll(() => pinInsideFrame(page, threadId)).toBe(true);
  });
}

test("opening a comment on a quote brings the quote into view at 150% zoom too", async ({
  page,
}) => {
  await open(page);
  await revealThread(page, "thread-quotes-top");
  await expect(pageFrame(page).locator("#quotes-top")).toBeInViewport();
  await page.keyboard.down("Control");
  await wheelOnPage(page, ZOOM_TO_150_DELTA);
  await page.keyboard.up("Control");
  await expect(zoomReadout(page)).toHaveValue("150%");

  for (const { claim, threadId, block, quote } of QUOTE_CASES) {
    expect(await quoteInView(page, block, quote), claim).toBe(false);
    await revealThread(page, threadId);
    await expect
      .poll(() => quoteInView(page, block, quote), { message: claim })
      .toBe(true);
  }
});

test("a missing page stays on its stand-in when Comments turns on", async ({
  page,
}) => {
  await open(page);
  await clickInPage(page, "#away");
  await expect(page.getByText(MISSING)).toBeVisible();

  await setComments(page, true);

  await expect(page.getByText(MISSING)).toBeVisible();
  await expect(
    page.getByText("Comments can't be added on this page."),
  ).toHaveCount(0);
  await expect(page.locator("[data-canvas-selection-overlay]")).toHaveCount(0);
  await expect(page.getByRole("dialog", { name: "New comment" })).toHaveCount(
    0,
  );

  await page.getByRole("button", { name: "Go home" }).click();
  await expect(pageFrame(page).locator("#counter")).toBeVisible();
  await expect(page.getByText(MISSING)).toHaveCount(0);
});

test("Retry stays available from the first failed read through an automatic retry", async ({
  page,
}) => {
  await open(page);
  const held = Promise.withResolvers<void>();
  let attempts = 0;
  await page.route("**/broken.html", async (route) => {
    attempts += 1;
    if (attempts === 2) await held.promise;
    await route.fallback();
  });
  await clickInPage(page, "#broken");
  const notice = page.getByText(UNREACHABLE);
  const retry = page.getByRole("button", { name: "Retry" });
  try {
    await expect(notice).toBeVisible();
    await retry.focus();
    await expect.poll(() => attempts).toBe(2);
    await expect(notice).toBeVisible();
    await expect(retry).toBeFocused();
  } finally {
    held.resolve();
  }
});

test("an unreachable page stays on its stand-in when Comments turns on", async ({
  page,
}) => {
  await open(page);
  await clickInPage(page, "#broken");
  await expect(page.getByText(UNREACHABLE)).toBeVisible();

  await setComments(page, true);

  await expect(page.getByText(UNREACHABLE)).toBeVisible();
  await expect(
    page.getByText("Comments can't be added on this page."),
  ).toHaveCount(0);
  await expect(page.locator("[data-canvas-selection-overlay]")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Retry" })).toBeVisible();

  await page.getByRole("button", { name: "Back" }).click();
  await expect(pageFrame(page).locator("#counter")).toBeVisible();
  await expect(page.getByText(UNREACHABLE)).toHaveCount(0);
});

test("a link still opens the other page while Comments is off, and that page still runs", async ({
  page,
}, testInfo) => {
  await open(page);
  await clickInPage(page, "#detail");
  await expect(pageFrame(page).locator("#marked")).toBeVisible();
  await expect(page.locator("[data-canvas-selection-overlay]")).toHaveCount(0);
  // The page's script stamps its load id and wires the counter in one task,
  // so once the id is on the root the page counts a click that reaches it.
  await expect(pageFrame(page).locator("html")).toHaveAttribute(
    "data-load-id",
    /.+/,
  );
  const loadedAs = (await memory(page)).loadId;

  const counter = pageFrame(page).locator("#counter");
  try {
    await clickInPage(page, "#counter");
    await expect(counter).toHaveText("count 1");
    // Still the document that took the click, not a second load of it.
    expect((await memory(page)).loadId).toBe(loadedAs);
  } catch (error) {
    const now = await memory(page).then(
      (after) => after.loadId,
      (readError: unknown) =>
        `unreadable: ${readError instanceof Error ? readError.message : String(readError)}`,
    );
    await testInfo.attach("load-id", {
      body: `before the click: ${loadedAs}\nafter: ${now}\n`,
      contentType: "text/plain",
    });
    throw error;
  }
});

test("a chat card takes a comment in full once expanded, though its row clips what paints outside it", async ({
  page,
}) => {
  await serveArtifactFromPage(page);
  await page.goto(`${fixture("html-artifact-comment-mode")}?layout=chat-row`);
  await expect(pageFrame(page).locator("#counter")).toHaveText("count 0");
  // Inline, the card has no Comments: a draft would be clipped by its row.
  await expect(commentsButton(page)).toHaveCount(0);
  // Inline, a card's controls come up on hover or focus.
  await page.getByRole("button", { name: "Expand" }).focus();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("dialog", { name: FRAME_TITLE })).toBeVisible();
  await expect(commentsButton(page)).toHaveAttribute("aria-pressed", "false");
  await commentsButton(page).focus();
  await page.keyboard.press("Enter");
  await expect(commentsButton(page)).toHaveAttribute("aria-pressed", "true");

  // The draft box takes the click only where the raised card took it: not
  // clipped by the row, not left behind the inert page.
  await commentOn(page, "#broken");
});

test("a comment on an element taller than the window opens a box inside the window", async ({
  page,
}) => {
  await open(page);
  await setComments(page, true);
  await wheelUntilTopAboveFrame(page, "#tall");

  const target = await elementBoxInPage(page, "#tall");
  const viewport = page.viewportSize();
  if (viewport === null) throw new Error("no viewport");
  expect(target.height).toBeGreaterThan(viewport.height);

  const point = await pointInFrame(page);
  await page.mouse.click(point.x, point.y);
  const dialog = page.getByRole("dialog", { name: "New comment" });
  await expect(dialog).toBeVisible();

  await expect
    .poll(async () => {
      const box = await boxOf(dialog);
      return (
        box.y >= 0 &&
        box.y + box.height <= viewport.height &&
        box.x >= 0 &&
        box.x + box.width <= viewport.width
      );
    })
    .toBe(true);
});

test("a comment on a script-built element opens its box beside that element, not its tall container", async ({
  page,
}) => {
  await open(page);
  await setComments(page, true);
  await pageFrame(page)
    .locator("#tall")
    .evaluate((element) => {
      element.innerHTML =
        '<div style="padding-top:600px"><p id="built" style="margin:0;padding:8px">Built by a script.</p></div>';
    });
  await wheelUntilInside(page, "#built");

  const frameBox = await boxOf(frameElement(page));
  const container = await elementBoxInPage(page, "#tall");
  expect(container.y).toBeLessThan(frameBox.y);
  expect(container.y + container.height).toBeGreaterThan(
    frameBox.y + frameBox.height,
  );

  const built = await elementBoxInPage(page, "#built");
  const point = await centreOf(pageFrame(page).locator("#built"));
  await page.mouse.click(point.x, point.y);

  const dialog = page.getByRole("dialog", { name: "New comment" });
  await expect(dialog).toBeVisible();
  await expect(dialog).toContainText(
    "Built by a script; commenting on its container",
  );
  await expect
    .poll(async () => {
      const box = await boxOf(dialog);
      return Math.min(
        Math.abs(box.y - (built.y + built.height)),
        Math.abs(built.y - (box.y + box.height)),
      );
    })
    .toBeLessThanOrEqual(12);
});

// A comment far taller than the window must not push its own Comment button
// out of reach: the long text scrolls inside the editor instead.
const VERY_LONG_COMMENT = "review note ".repeat(500);

async function openNewCommentWithLongText(page: Page): Promise<Locator> {
  await open(page);
  await setComments(page, true);
  await hoverElement(page, "#counter");
  await clickInPage(page, "#counter");
  const dialog = page.getByRole("dialog", { name: "New comment" });
  const editor = dialog.locator('[data-slot="comment-composer-editor"]');
  await editor.click();
  await page.keyboard.insertText(VERY_LONG_COMMENT);
  return dialog;
}

test("a very long new comment keeps its Comment button inside the window", async ({
  page,
}) => {
  const dialog = await openNewCommentWithLongText(page);

  await expect(
    dialog.getByRole("button", { name: "Comment", exact: true }),
  ).toBeInViewport({ ratio: 1 });
});

test("a very long new comment scrolls inside the editor and follows the caret", async ({
  page,
}) => {
  const dialog = await openNewCommentWithLongText(page);
  const editor = dialog.locator('[data-slot="comment-composer-editor"]');

  await page.keyboard.insertText(" the last words");

  await expect
    .poll(() =>
      editor.evaluate((element) => ({
        overflows: element.scrollHeight > element.clientHeight,
        // Scrolled to the last line the caret is on: what is left below the
        // visible area is less than one line (the editor's bottom padding).
        atEnd:
          element.scrollHeight - element.scrollTop - element.clientHeight < 16,
      })),
    )
    .toEqual({ overflows: true, atEnd: true });
});
