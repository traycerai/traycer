import { expect, test, type Locator, type Page } from "@playwright/test";

import {
  ANOTHER_PAGE,
  expectPointing,
  expectSays,
  GO_BACK,
  IN_VIEW,
  lineSays,
  type LineSays,
  NO_BOX,
  NOT_SAVED,
  NOT_SHOWN,
  PAGE_CHANGED,
  recordBox,
  recordNotices,
  SELECT_AGAIN,
} from "./support/comment-line.ts";
import {
  clipDrawing,
  drawInstead,
  SHAPES_BEYOND_THEIR_DRAWING,
} from "./support/drawn-shapes.ts";
import { fixture, pageDrawn } from "./support/fixtures.ts";
import {
  holdAnswers,
  installAnswerHold,
  releaseAnswers,
  waitForHeldAnswer,
} from "./support/held-page-answers.ts";
import { holdPolls, installPollHold } from "./support/held-polls.ts";
import {
  type PageReport,
  type PlaceAnswer,
  recordPageReports,
  recordPlaceAnswers,
} from "./support/place-answers.ts";
import {
  edgeApart,
  hoverOutline,
  hoverUntilOutlined,
} from "./support/selection-outline.ts";

// A press that starts a comment replaces the task's open draft, so the draft
// must be asked about, once. The question comes from the opener
// (`yieldOpenDraft`, reached by a pick). In comment mode the guest cancels its
// own mousedown, so a mouse or touch pick never moves focus into the frame and
// relays no press: the pick alone asks. Focus reaches the frame only by
// keyboard (Tab). The press the relay then dispatches on the frame element
// carries the opener mark while Comments is on, so the draft box leaves it
// alone and that Tab asks nothing.
//
// Every gesture is followed to its own end, never to a quiet interval: the
// guest's pick message arrives, the pick's terminal is observed (its question,
// or for an accepted question the draft moving to the new element), and then
// the selection ring settles: on the picked element, or after a declined
// question back on the one the draft is on. A trace installed in the top
// window counts the guest's pick messages and the relayed frame presses, so
// each gesture also proves how many of each it produced.
//
// Everything is real input at element centres in the real comment surface and
// sandboxed frame; the questions are the page's `window.confirm` dialogs.

test.use({ viewport: { width: 900, height: 700 }, actionTimeout: 10_000 });

const FRAME_TITLE = "Comment page";
const DISCARD_QUESTION = "Discard this comment draft?";
const WORDS = "unsent words";
const MAX_TABS = 8;

interface CommentModeProbe {
  readonly serve: (url: string) => Promise<{
    readonly status: number;
    readonly mediaType: string;
    readonly base64: string;
  }>;
  readonly lastThreadId: () => string | null;
  readonly changePage: () => void;
}

interface PressTrace {
  picks: number;
  relayed: number;
}

interface ProbeWindow extends Window {
  __commentModeProbe?: CommentModeProbe;
  __pressTrace?: PressTrace;
}

interface Box {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

interface Answers {
  readonly asked: string[];
  accept: boolean;
}

/** `window.confirm` questions, answered as `accept` says when each arrives. */
function answerConfirms(page: Page): Answers {
  const state: Answers = { asked: [], accept: false };
  page.on("dialog", (dialog) => {
    state.asked.push(dialog.message());
    void (state.accept ? dialog.accept() : dialog.dismiss());
  });
  return state;
}

/**
 * Runs in the top window before the app: counts the guest's pick messages and
 * the presses the relay replays on the frame element (synthetic clicks whose
 * target is an iframe). Init scripts also run in frames, which are skipped.
 */
function installPressTrace(): void {
  if (window !== window.top) return;
  const trace = { picks: 0, relayed: 0 };
  Reflect.set(window, "__pressTrace", trace);
  window.addEventListener("message", (event) => {
    const data: unknown = event.data;
    if (typeof data !== "object" || data === null) return;
    if (!("jsonrpc" in data) || !("method" in data)) return;
    if (data.jsonrpc === "2.0" && data.method === "traycer/canvas/pick")
      trace.picks += 1;
  });
  window.addEventListener("click", (event) => {
    if (!event.isTrusted && event.target instanceof HTMLIFrameElement)
      trace.relayed += 1;
  });
}

async function readTrace(page: Page): Promise<PressTrace> {
  return page.evaluate(() => {
    const trace = (window as ProbeWindow).__pressTrace;
    if (trace === undefined)
      throw new Error("the press trace is not installed");
    return { picks: trace.picks, relayed: trace.relayed };
  });
}

function frameElement(page: Page): Locator {
  return page.locator(`iframe[title="${FRAME_TITLE}"]`);
}

function pageFrame(page: Page) {
  return page.frameLocator(`iframe[title="${FRAME_TITLE}"]`);
}

function commentsToggle(page: Page): Locator {
  return page.getByRole("button", { name: "Comments" });
}

function newComment(page: Page): Locator {
  return page.getByRole("dialog", { name: "New comment" });
}

function draftText(page: Page): Locator {
  return page
    .locator('[data-slot="anchored-draft-popover"]')
    .locator('[contenteditable="true"]');
}

/** What the draft says it is on: the line above its composer. */
function draftLabel(page: Page): Locator {
  return page.locator('[data-slot="anchored-draft-popover"] > button').first();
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

async function openAt(page: Page, query: string): Promise<void> {
  await serveArtifactFromPage(page);
  await page.addInitScript(installPressTrace);
  await page.goto(`${fixture("html-artifact-comment-mode")}${query}`);
  await expect(pageFrame(page).locator("#counter")).toHaveText("count 0");
  await expect(commentsToggle(page)).toHaveAttribute("aria-pressed", "false");
}

async function open(page: Page): Promise<void> {
  await openAt(page, "");
}

/**
 * Press the toggle and wait for the mode to flip. Only for a press that does
 * flip it: turning Comments on, or off with no typed text to ask about.
 */
async function pressComments(page: Page, on: boolean): Promise<void> {
  await commentsToggle(page).click();
  await expect(commentsToggle(page)).toHaveAttribute(
    "aria-pressed",
    on ? "true" : "false",
  );
}

/** A box measured in the page, where the app draws it. */
async function inApp(page: Page, inner: Box): Promise<Box> {
  const frameBox = await frameElement(page).boundingBox();
  if (frameBox === null) throw new Error("no layout box for the frame");
  return {
    x: frameBox.x + inner.x,
    y: frameBox.y + inner.y,
    width: inner.width,
    height: inner.height,
  };
}

async function boxInPage(page: Page, selector: string): Promise<Box> {
  const inner = await pageFrame(page)
    .locator(selector)
    .evaluate((element) => {
      const rect = element.getBoundingClientRect();
      return { x: rect.x, y: rect.y, width: rect.width, height: rect.height };
    });
  return inApp(page, inner);
}

/** Where an element's text is drawn, which can be narrower than the element. */
async function textInPage(page: Page, selector: string): Promise<Box> {
  const inner = await pageFrame(page)
    .locator(selector)
    .evaluate((element) => {
      const range = document.createRange();
      range.selectNodeContents(element);
      const rect = range.getBoundingClientRect();
      return { x: rect.x, y: rect.y, width: rect.width, height: rect.height };
    });
  return inApp(page, inner);
}

/** Whole CSS pixels at the element's centre, so a touch lands where a mouse does. */
async function centreInPage(
  page: Page,
  selector: string,
): Promise<{ x: number; y: number }> {
  const box = await boxInPage(page, selector);
  return {
    x: Math.round(box.x + box.width / 2),
    y: Math.round(box.y + box.height / 2),
  };
}

/** Largest edge by which `marker` misses the element's box. */
async function boxDelta(
  page: Page,
  marker: Locator,
  selector: string,
): Promise<number> {
  const outline = await marker.first().boundingBox();
  if (outline === null) return Number.POSITIVE_INFINITY;
  return edgeApart(outline, await boxInPage(page, selector));
}

/** The picked element's rectangle: the outline with the selection's ring. */
function selectionRing(page: Page): Locator {
  return page.locator("[data-canvas-selection-outline].ring-1");
}

/** Hover, then press: the way a reader picks with a mouse. */
async function mousePick(page: Page, selector: string): Promise<void> {
  await hoverUntilOutlined(page, page, () => boxInPage(page, selector));
  const centre = await centreInPage(page, selector);
  await page.mouse.click(centre.x, centre.y);
}

/** The press right where the pointer lands, with no hover before it. */
async function mouseClick(page: Page, selector: string): Promise<void> {
  await pageDrawn(pageFrame(page));
  const centre = await centreInPage(page, selector);
  await page.mouse.click(centre.x, centre.y);
}

/**
 * Resolves once the page takes a pick where it stands. The app tells a page
 * that Comments is on after its view, which moves what is in it.
 */
async function pageTakesPicks(page: Page): Promise<void> {
  await pageDrawn(pageFrame(page));
  await expect(pageFrame(page).locator("html")).toHaveCSS(
    "cursor",
    "crosshair",
  );
}

async function tap(page: Page, selector: string): Promise<void> {
  await pageTakesPicks(page);
  const centre = await centreInPage(page, selector);
  await page.touchscreen.tap(centre.x, centre.y);
}

/**
 * One pick, followed to its end: the guest delivers exactly one pick message,
 * `terminal` observes what the pick finally did, and the selection ring settles
 * on `ringOn`. Nothing is relayed by a pick, so the relayed count stays where
 * it was.
 */
async function gesture(
  page: Page,
  ringOn: string,
  press: () => Promise<void>,
  terminal: () => Promise<void>,
): Promise<void> {
  const before = await readTrace(page);
  await press();
  await expect
    .poll(async () => (await readTrace(page)).picks)
    .toBe(before.picks + 1);
  await terminal();
  await expect
    .poll(() => boxDelta(page, selectionRing(page), ringOn))
    .toBeLessThanOrEqual(2);
  expect(await readTrace(page)).toEqual({
    picks: before.picks + 1,
    relayed: before.relayed,
  });
}

/**
 * The questions asked so far are exactly `count`. A declined pick ends at its
 * question, and nothing a gesture asks comes after its terminal.
 */
async function expectQuestions(answers: Answers, count: number): Promise<void> {
  await expect.poll(() => answers.asked.length).toBe(count);
  expect(answers.asked).toHaveLength(count);
  for (const question of answers.asked)
    expect(question).toContain(DISCARD_QUESTION);
}

/** Comments on, a draft opened on `#top`, and `WORDS` typed into it. */
async function openDirtyDraft(page: Page): Promise<string> {
  await pressComments(page, true);
  await gesture(
    page,
    "#top",
    () => mousePick(page, "#top"),
    () => expect(newComment(page)).toBeVisible(),
  );
  await draftText(page).fill(WORDS);
  await expect(draftText(page)).toHaveText(WORDS);
  const label = await draftLabel(page).textContent();
  if (label === null) throw new Error("the draft has no label");
  return label;
}

async function frameHasFocus(page: Page): Promise<boolean> {
  return page.evaluate(() => document.activeElement?.tagName === "IFRAME");
}

test("a pick on another element asks once, and declining keeps the draft where it was", async ({
  page,
}) => {
  const answers = answerConfirms(page);
  await open(page);
  const label = await openDirtyDraft(page);
  await expectQuestions(answers, 0);

  await gesture(
    page,
    "#top",
    () => mousePick(page, "#note"),
    () => expectQuestions(answers, 1),
  );

  await expect(newComment(page)).toBeVisible();
  await expect(draftLabel(page)).toHaveText(label);
  await expect(draftText(page)).toHaveText(WORDS);
});

test("each further pick asks again", async ({ page }) => {
  const answers = answerConfirms(page);
  await open(page);
  await openDirtyDraft(page);
  await gesture(
    page,
    "#top",
    () => mousePick(page, "#note"),
    () => expectQuestions(answers, 1),
  );

  await gesture(
    page,
    "#top",
    () => mousePick(page, "#fresh"),
    () => expectQuestions(answers, 2),
  );

  await expect(draftText(page)).toHaveText(WORDS);
});

test("accepting the question moves the draft to the picked element, empty", async ({
  page,
}) => {
  const answers = answerConfirms(page);
  await open(page);
  const label = await openDirtyDraft(page);
  answers.accept = true;

  await gesture(
    page,
    "#note",
    () => mousePick(page, "#note"),
    async () => {
      await expectQuestions(answers, 1);
      await expect(draftLabel(page)).not.toHaveText(label);
    },
  );

  await expect(newComment(page)).toBeVisible();
  await expect(draftText(page)).not.toContainText(WORDS);
  await expect(page.getByText(WORDS)).toHaveCount(0);
});

test("declining the question Comments asks keeps the mode, and the next pick asks once", async ({
  page,
}) => {
  const answers = answerConfirms(page);
  await open(page);
  await openDirtyDraft(page);

  // The toggle asks once, from its click, and declining keeps the box, its
  // text and the mode.
  await commentsToggle(page).click();
  await expectQuestions(answers, 1);
  await expect(commentsToggle(page)).toHaveAttribute("aria-pressed", "true");
  await expect(draftText(page)).toHaveText(WORDS);

  await gesture(
    page,
    "#top",
    () => mouseClick(page, "#note"),
    () => expectQuestions(answers, 2),
  );

  await expect(draftText(page)).toHaveText(WORDS);
});

test("Tab into the frame asks nothing, and the next pick asks once", async ({
  page,
}) => {
  const answers = answerConfirms(page);
  await open(page);
  await openDirtyDraft(page);
  const before = await readTrace(page);

  // Keyboard is the only way focus enters the frame in comment mode. The press
  // the relay dispatches on the frame element announces it, and the frame
  // carries the opener mark while Comments is on.
  await commentsToggle(page).focus();
  let inFrame = false;
  for (let tabs = 0; tabs < MAX_TABS && !inFrame; tabs += 1) {
    await page.keyboard.press("Tab");
    inFrame = await frameHasFocus(page);
  }
  expect(inFrame).toBe(true);
  await expect
    .poll(async () => (await readTrace(page)).relayed)
    .toBe(before.relayed + 1);
  expect(answers.asked).toHaveLength(0);
  await expect(draftText(page)).toHaveText(WORDS);

  await gesture(
    page,
    "#top",
    () => mousePick(page, "#fresh"),
    () => expectQuestions(answers, 1),
  );

  await expect(draftText(page)).toHaveText(WORDS);
});

function zoomIn(page: Page): Locator {
  return page.getByRole("button", { name: "Zoom in" });
}

function zoomLevel(page: Page): Locator {
  return page.getByRole("textbox", { name: "Zoom level" });
}

test("a press on a control beside the page asks nothing and acts, and the draft can still be saved", async ({
  page,
}) => {
  const answers = answerConfirms(page);
  await open(page);
  await openDirtyDraft(page);

  await zoomIn(page).click();

  await expect(zoomLevel(page)).toHaveValue("120%");
  await expect(draftText(page)).toHaveText(WORDS);

  await newComment(page)
    .getByRole("button", { name: "Comment", exact: true })
    .click();

  await expect(newComment(page)).toHaveCount(0);
  const saved = await page.evaluate(() =>
    (window as ProbeWindow).__commentModeProbe?.lastThreadId(),
  );
  expect(saved).toBe("thread-posted-1");
  expect(answers.asked).toHaveLength(0);
});

function draftBox(page: Page): Locator {
  return page.locator('[data-slot="anchored-draft-popover"]');
}

async function ringBox(page: Page): Promise<Box> {
  const at = await selectionRing(page).boundingBox();
  if (at === null) throw new Error("no outline");
  return at;
}

/** How far the box is from standing under the outline, its left edge on it. */
async function boxOffOutline(page: Page): Promise<number> {
  const on = await ringBox(page);
  const at = await draftBox(page).boundingBox();
  if (at === null) return Number.POSITIVE_INFINITY;
  return Math.max(
    Math.abs(at.x - on.x),
    Math.abs(at.y - (on.y + on.height + 8)),
  );
}

// The page scrolls inside its frame: the outline follows its element there, and
// the box follows the outline, to the edge of its view once that is past it.
test("takes the box along as the page scrolls", async ({ page }) => {
  await open(page);
  await pressComments(page, true);
  // Indented, so that the box is not held off the edge of its view beside it.
  await mousePick(page, "#fresh");
  await expect(newComment(page)).toBeVisible();
  await draftText(page).fill(WORDS);
  const box = draftBox(page);
  const outline = (): Promise<Box> => ringBox(page);
  const offOutline = (): Promise<number> => boxOffOutline(page);
  await expect.poll(offOutline).toBeLessThanOrEqual(1);
  const before = await outline();
  // Over the page, clear of the box.
  await page.mouse.move(800, 600);

  await page.mouse.wheel(0, 20);

  await expect
    .poll(async () => (await outline()).y)
    .toBeLessThan(before.y - 10);
  await expect.poll(offOutline).toBeLessThanOrEqual(1);

  await page.mouse.wheel(0, 900);

  // Past the element, the box rests below the chip over the page's corner.
  const chip = await page
    .getByRole("toolbar", { name: "HTML artifact controls" })
    .boundingBox();
  if (chip === null) throw new Error("no layout box for the chip");
  await expect
    .poll(async () => {
      const at = await box.boundingBox();
      return at === null ? null : Math.round(at.y - chip.y - chip.height);
    })
    .toBe(8);
  // The element is above the page's view.
  await expectPointing(draftBox(page), 0);
  await expect(draftText(page)).toHaveText(WORDS);
});

/** A comment on the detail page, with the entry page then put on show. */
async function commentThenGoHome(page: Page): Promise<void> {
  await open(page);
  await mouseClick(page, "#detail");
  await expect(pageFrame(page).locator("#marked")).toBeVisible();
  await pressComments(page, true);
  await mousePick(page, "#marked");
  await expect(newComment(page)).toBeVisible();
  await draftText(page).fill(WORDS);
  expect(await lineSays(draftBox(page))).toEqual(IN_VIEW);
  await page.getByRole("button", { name: "Home" }).click();
  await expect(pageFrame(page).locator("#top")).toBeVisible();
}

test("says it is on another page, with no arrow, with another page on show", async ({
  page,
}) => {
  await commentThenGoHome(page);

  await expect.poll(() => lineSays(draftBox(page))).toEqual(ANOTHER_PAGE);
  await expect(draftText(page)).toHaveText(WORDS);
});

test("pressed with another page on show, the line turns back to the comment's page", async ({
  page,
}) => {
  await commentThenGoHome(page);
  await expect.poll(() => lineSays(draftBox(page))).toEqual(ANOTHER_PAGE);

  await draftBox(page).locator(":scope > button").first().click();

  await expect(pageFrame(page).locator("#marked")).toBeVisible();
  await expect.poll(() => lineSays(draftBox(page))).toEqual(IN_VIEW);
  await expect(draftText(page)).toBeFocused();
});

/**
 * How far the box is from standing under the element, by height alone: the box
 * is held off the page's edge, where some elements start.
 */
async function offUnder(page: Page, selector: string): Promise<number> {
  const at = await draftBox(page).boundingBox();
  if (at === null) return Number.POSITIVE_INFINITY;
  const on = await boxInPage(page, selector);
  return Math.abs(at.y - on.y - on.height - 8);
}

// Centred, so that the box has room under the element and does not lie over it.
for (const from of [
  {
    where: "from another page",
    leave: async (page: Page): Promise<void> => {
      await page.getByRole("button", { name: "Home" }).click();
      await expect(pageFrame(page).locator("#top")).toBeVisible();
      await expect.poll(() => lineSays(draftBox(page))).toEqual(ANOTHER_PAGE);
    },
  },
  {
    where: "on the same page",
    leave: async (page: Page): Promise<void> => {
      await pageFrame(page)
        .locator("html")
        .evaluate(() => {
          scrollTo(0, 0);
        });
      await expectPointing(draftBox(page), 180);
    },
  },
])
  test(`brings an element far down into view, clear of the box, with one press ${from.where}`, async ({
    page,
  }) => {
    await open(page);
    await mouseClick(page, "#detail");
    const far = pageFrame(page).locator("#far");
    await far.evaluate((element) => {
      element.scrollIntoView({ block: "center" });
    });
    await pressComments(page, true);
    await mousePick(page, "#far");
    await expect(newComment(page)).toBeVisible();
    await draftText(page).fill(WORDS);
    await from.leave(page);
    const stop = await recordNotices(page);

    await draftBox(page).locator(":scope > button").first().click();

    await expect(far).toBeInViewport();
    await expect.poll(() => lineSays(draftBox(page))).toEqual(IN_VIEW);
    await expect.poll(() => offUnder(page, "#far")).toBeLessThanOrEqual(1);
    await expect(draftText(page)).toBeFocused();
    // A page still loading does not say that it has lost the element, and does
    // not take the box away.
    const said = await stop();
    expect(said).not.toContain("Not found");
    expect(said).not.toContain(NO_BOX);
  });

// The line waits for the other page to come up and then brings the element into
// view: once however often it is pressed, and not once the comment is gone.
test("leaves another page at its top as it comes, once the comment waiting for it is cancelled", async ({
  page,
}) => {
  answerConfirms(page).accept = true;
  await open(page);
  await mouseClick(page, "#detail");
  const far = pageFrame(page).locator("#far");
  await far.evaluate((element) => {
    element.scrollIntoView({ block: "center" });
  });
  await pressComments(page, true);
  await mousePick(page, "#far");
  await expect(newComment(page)).toBeVisible();
  await draftText(page).fill(WORDS);
  await page.getByRole("button", { name: "Home" }).click();
  await expect(pageFrame(page).locator("#top")).toBeVisible();
  await expect.poll(() => lineSays(draftBox(page))).toEqual(ANOTHER_PAGE);
  // The detail page does not come until it is let.
  const held: (() => void)[] = [];
  let holds = true;
  await page.route(
    /^https:\/\/artifact-[^/]+\.traycer-artifact\.invalid\//,
    async (route) => {
      if (holds)
        await new Promise<void>((resolve) => {
          held.push(resolve);
        });
      await route.fallback();
    },
  );
  const line = draftBox(page).locator(":scope > button").first();
  await line.click();
  await expect.poll(() => held.length).toBeGreaterThan(0);
  await line.click();
  await draftBox(page).getByRole("button", { name: "Cancel" }).click();
  await expect(draftBox(page)).toHaveCount(0);

  holds = false;
  for (const release of held) release();

  await expect(far).toBeAttached();
  await painted(page);
  // A new comment picked on the page as it came: by the time its box is up, the
  // page has answered what was asked of it after anything asked as it came, a
  // scroll to the element among them. The element picked is held on screen,
  // wherever such a scroll would leave the page.
  await pageFrame(page)
    .locator("#marked")
    .evaluate((element: HTMLElement) => {
      Object.assign(element.style, {
        position: "fixed",
        top: "200px",
        left: "16px",
      });
    });
  // The pin on that element's comment: the app has taken the page in, and
  // hears what it reports.
  await expect(
    page.getByRole("button", { name: /^Open comment/ }),
  ).toBeVisible();
  await mousePick(page, "#marked");
  await expect(newComment(page)).toBeVisible();
  expect(
    await pageFrame(page)
      .locator("html")
      .evaluate(() => scrollY),
  ).toBe(0);
});

/** A comment with words on an element of the page on show, its box under it. */
async function commentOn(page: Page, selector: string): Promise<void> {
  await open(page);
  await pressComments(page, true);
  await mousePick(page, selector);
  await expect(newComment(page)).toBeVisible();
  await draftText(page).fill(WORDS);
  await expect.poll(() => offUnder(page, selector)).toBeLessThanOrEqual(1);
}

/**
 * Moves the app off the window's corner, where a task's tile is: a frame taken
 * out of the document measures as that corner.
 */
async function moveOffTheCorner(page: Page, selector: string): Promise<void> {
  await page.evaluate(() => {
    const root = document.querySelector<HTMLElement>("#root");
    if (root !== null)
      Object.assign(root.style, {
        boxSizing: "border-box",
        height: "100vh",
        padding: "76px 0 0 16px",
      });
  });
  await expect.poll(() => offUnder(page, selector)).toBeLessThanOrEqual(1);
}

/**
 * Waits for the page on show to have painted. It has a process of its own, and
 * a pointer move made before then can be lost.
 */
async function painted(page: Page): Promise<void> {
  await pageFrame(page)
    .locator("html")
    .evaluate(
      () =>
        new Promise<void>((resolve) => {
          requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
        }),
    );
}

/** Somebody else writes the page anew, and it has loaded again. */
async function changePage(page: Page): Promise<void> {
  const document = pageFrame(page).locator("html");
  const loaded = await document.getAttribute("data-load-id");
  await page.evaluate(() =>
    (window as ProbeWindow).__commentModeProbe?.changePage(),
  );
  await expect(document).not.toHaveAttribute("data-load-id", loaded ?? "");
  await painted(page);
}

async function boxNow(page: Page): Promise<Box> {
  const at = await draftBox(page).boundingBox();
  if (at === null) throw new Error("no comment box");
  return at;
}

// A page loading again has no frame for a moment, and is still the page on
// show: its box may not say otherwise in any frame the browser paints.
test("takes the box from its element's old place to the new one, and nowhere else, as the page loads again, outlined there", async ({
  page,
}) => {
  await commentOn(page, "#top");
  await moveOffTheCorner(page, "#top");
  const before = await boxNow(page);
  const stop = await recordBox(page);

  await changePage(page);

  // The element has moved down the new page: a box that stayed where it was
  // would be above it.
  await expect.poll(() => offUnder(page, "#top")).toBeLessThanOrEqual(1);
  const after = await boxNow(page);
  expect(after.y - before.y).toBeGreaterThan(20);
  await expect
    .poll(() => boxDelta(page, selectionRing(page), "#top"))
    .toBeLessThanOrEqual(2);
  const frames = await stop();
  expect(frames.length).toBeGreaterThan(2);
  // In every frame at the old place or the new one, and nowhere else.
  expect(
    frames.filter(({ x, y }) =>
      [before, after].every(
        (at) => Math.abs(x - at.x) > 1 || Math.abs(y - at.y) > 1,
      ),
    ),
  ).toEqual([]);
  expect(frames.filter(({ notice }) => notice !== "")).toEqual([]);
  await expect(draftText(page)).toHaveText(WORDS);
});

// As after a save the page refused: what is picked next takes the words.
for (const next of [
  // The element can lie right under the box by then.
  { pick: "that element", selector: "#fresh", scroll: 200 },
  { pick: "another element", selector: "#top", scroll: 0 },
])
  test(`says its page changed, its box where it was, of an element with no id, and takes the words to ${next.pick}, picked then, with no question`, async ({
    page,
  }) => {
    const answers = answerConfirms(page);
    // The paragraph has no id of its own.
    await commentOn(page, "#fresh");
    await moveOffTheCorner(page, "#fresh");
    const before = await boxNow(page);
    const stop = await recordBox(page);

    await changePage(page);

    await expect.poll(() => lineSays(draftBox(page))).toEqual(PAGE_CHANGED);
    const frames = await stop();
    expect(frames.length).toBeGreaterThan(2);
    // Not moved, and nothing else said, in any frame.
    expect(
      frames.filter(
        ({ x, y, notice }) =>
          x !== before.x ||
          y !== before.y ||
          (notice !== "" && notice !== "Page changed"),
      ),
    ).toEqual([]);
    await expect(draftText(page)).toHaveText(WORDS);
    await expectSays(draftBox(page), PAGE_CHANGED, null);

    await pageFrame(page)
      .locator("html")
      .evaluate((_, by) => {
        scrollBy(0, by);
      }, next.scroll);
    await mousePick(page, next.selector);

    await expect.poll(() => lineSays(draftBox(page))).toEqual(IN_VIEW);
    await expect
      .poll(() => offUnder(page, next.selector))
      .toBeLessThanOrEqual(1);
    await expect(draftText(page)).toHaveText(WORDS);
    expect(answers.asked).toEqual([]);
  });

/** The box's own button that sends what is written. */
function sendComment(page: Page): Locator {
  return draftBox(page).getByRole("button", { name: "Comment", exact: true });
}

/** The pin of the comment saved last. Its number goes by the others there. */
async function savedPin(page: Page): Promise<Locator> {
  const saved = await page.waitForFunction(() =>
    (window as ProbeWindow).__commentModeProbe?.lastThreadId(),
  );
  return page.locator(`[data-comment-pin="${await saved.jsonValue()}"]`);
}

/** How far a pin's spot, its top right, is from the top right of `on`. */
async function pinOff(pin: Locator, on: Box): Promise<number> {
  const at = await pin.boundingBox();
  if (at === null) return Number.POSITIVE_INFINITY;
  return Math.hypot(at.x + at.width - on.x - on.width, at.y - on.y);
}

// The first comment on an element with no id writes one into its live page, and
// a page that is not on show has none: the comment waits for the person.
test("keeps a first comment sent from another page than its element's, which has no id, saying to go back, and saves it there once back", async ({
  page,
}) => {
  const answers = answerConfirms(page);
  await openAt(page, "?savesInBackground");
  await mouseClick(page, "#detail");
  await expect(pageFrame(page).locator("#marked")).toBeVisible();
  await pressComments(page, true);
  await mousePick(page, "#fresh");
  await expect(newComment(page)).toBeVisible();
  await draftText(page).fill(WORDS);
  await page.getByRole("button", { name: "Home" }).click();
  await expect(pageFrame(page).locator("#top")).toBeVisible();
  await expect.poll(() => lineSays(draftBox(page))).toEqual(ANOTHER_PAGE);

  await sendComment(page).click();

  await expect(draftBox(page).getByRole("alert")).toHaveText(GO_BACK);
  await expect(draftText(page)).toHaveText(WORDS);
  // No new pick is asked for, so one made now is another comment, asked about.
  await painted(page);
  await mousePick(page, "#top");
  await expect
    .poll(() => answers.asked)
    .toEqual([expect.stringContaining(DISCARD_QUESTION)]);

  await draftLabel(page).click();
  // The page can take the comment once it has the element, outlined again.
  await expect
    .poll(() => boxDelta(page, selectionRing(page), "#fresh"))
    .toBeLessThanOrEqual(2);
  expect(await lineSays(draftBox(page))).toEqual(IN_VIEW);
  await sendComment(page).click();

  await expect(draftBox(page)).toHaveCount(0);
  const pin = await savedPin(page);
  await expect
    .poll(() => boxInPage(page, "#fresh").then((on) => pinOff(pin, on)))
    .toBeLessThanOrEqual(2);
});

// The first comment on an element writes an id into its live page, and the
// answer to that can come after the reader has turned to another page.
test("asks for no new pick of an element once the page was turned while its id was written", async ({
  page,
}) => {
  const answers = answerConfirms(page);
  await installAnswerHold(page);
  await openAt(page, "?savesInBackground");
  await mouseClick(page, "#detail");
  await expect(pageFrame(page).locator("#marked")).toBeVisible();
  await pressComments(page, true);
  await mousePick(page, "#fresh");
  await expect(newComment(page)).toBeVisible();
  await draftText(page).fill(WORDS);
  await holdAnswers(page, "stamped");
  await sendComment(page).click();
  await waitForHeldAnswer(page);

  await page.getByRole("button", { name: "Home" }).click();

  await expect.poll(() => lineSays(draftBox(page))).toEqual(ANOTHER_PAGE);
  await expect(draftBox(page).getByRole("alert")).toHaveText(GO_BACK);
  await releaseAnswers(page);
  // No new pick is asked for, so one made now is another comment, asked about.
  await mousePick(page, "#top");
  await expect
    .poll(() => answers.asked)
    .toEqual([expect.stringContaining(DISCARD_QUESTION)]);
  await draftLabel(page).click();
  // The line says in view from the place it kept, before the page is back. The
  // page can take the comment once it has the element, outlined again.
  await expect
    .poll(() => boxDelta(page, selectionRing(page), "#fresh"))
    .toBeLessThanOrEqual(2);
  await sendComment(page).click();
  await expect(draftBox(page)).toHaveCount(0);
});

// A busy page answers late, and Home pressed meanwhile reaches it only after
// the save has asked: what asks while the page still counts as current must not
// stand once the page has turned.
test("asks for no new pick of an element once its page, busy as Comment was pressed, has turned", async ({
  page,
}) => {
  const answers = answerConfirms(page);
  await openAt(page, "?savesInBackground");
  await mouseClick(page, "#detail");
  await expect(pageFrame(page).locator("#marked")).toBeVisible();
  await pressComments(page, true);
  await mousePick(page, "#fresh");
  await expect(newComment(page)).toBeVisible();
  await draftText(page).fill(WORDS);
  // Nothing the test asks of the browser arrives while the page is busy, a
  // mouse press included. So the app presses Comment and then Home itself, as
  // the page says it has started.
  const home = await page.getByRole("button", { name: "Home" }).elementHandle();
  await sendComment(page).evaluate((send: HTMLElement, turnHome) => {
    addEventListener("message", ({ data }: MessageEvent<unknown>) => {
      if (data !== "busy") return;
      send.click();
      // In the next task, by when the save has asked the page.
      setTimeout(() => (turnHome as HTMLElement).click(), 0);
    });
  }, home);
  // The loop's length is the condition: the page answers once it is over.
  await pageFrame(page)
    .locator("html")
    .evaluate(() => {
      setTimeout(() => {
        // Told in a task of its own: a message to another process leaves as
        // its task ends.
        parent.postMessage("busy", "*");
        setTimeout(() => {
          const until = performance.now() + 2000;
          while (performance.now() < until);
        }, 0);
      }, 0);
    });

  await expectSays(draftBox(page), ANOTHER_PAGE, GO_BACK);
  await mousePick(page, "#top");
  await expect
    .poll(() => answers.asked)
    .toEqual([expect.stringContaining(DISCARD_QUESTION)]);
  await draftLabel(page).click();
  // The page can take the comment once it has the element, outlined again.
  const ringOnFresh = (): Promise<number> =>
    boxDelta(page, selectionRing(page), "#fresh");
  await expect.poll(ringOnFresh).toBeLessThanOrEqual(2);
  // Its element was never lost: sending it again is what helps, and a pick of
  // another is another comment.
  await expectSays(draftBox(page), IN_VIEW, NOT_SAVED);
  await mousePick(page, "#marked");
  await expect.poll(() => answers.asked.length).toBe(2);
  await expect(draftText(page)).toHaveText(WORDS);
  await expect.poll(ringOnFresh).toBeLessThanOrEqual(2);
  await sendComment(page).click();
  await expect(draftBox(page)).toHaveCount(0);
  const pin = await savedPin(page);
  await expect
    .poll(() => boxInPage(page, "#fresh").then((on) => pinOff(pin, on)))
    .toBeLessThanOrEqual(2);
});

// Its element is gone for good, so going anywhere would not help.
test("asks for a new pick as a first comment is sent to a page that somebody has changed", async ({
  page,
}) => {
  await openAt(page, "?savesInBackground");
  await pressComments(page, true);
  await mousePick(page, "#fresh");
  await expect(newComment(page)).toBeVisible();
  await draftText(page).fill(WORDS);
  await changePage(page);
  await expect.poll(() => lineSays(draftBox(page))).toEqual(PAGE_CHANGED);

  await sendComment(page).click();

  await expectSays(draftBox(page), PAGE_CHANGED, SELECT_AGAIN);
  await expect(draftText(page)).toHaveText(WORDS);
});

// An element with no box of its own is shown by what it holds, so that is what
// the line's press scrolls to.
test("scrolls back to an element that has no box of its own, the line pressed", async ({
  page,
}) => {
  await open(page);
  await pressComments(page, true);
  await pageTakesPicks(page);
  const selector = "section.block >> nth=0";
  const section = pageFrame(page).locator(selector);
  // In the room under its text, where a press picks the section itself.
  const on = await boxInPage(page, selector);
  const room = { x: on.x + 8, y: on.y + on.height - 6 };
  await page.mouse.move(room.x, room.y);
  await expect
    .poll(() => boxDelta(page, hoverOutline(page), selector))
    .toBeLessThanOrEqual(2);
  await page.mouse.click(room.x, room.y);
  await expect(newComment(page)).toBeVisible();
  await expect(draftLabel(page)).toContainText("Section");
  await draftText(page).fill(WORDS);
  await section.evaluate((element: HTMLElement) => {
    element.style.display = "contents";
    element.querySelector("h2")?.style.setProperty("display", "none");
  });
  await pageFrame(page)
    .locator("html")
    .evaluate(() => {
      scrollBy(0, 2000);
    });
  await expectPointing(draftBox(page), 0);

  await draftLabel(page).click();

  await expect.poll(() => lineSays(draftBox(page))).toEqual(IN_VIEW);
  await expect(section.locator("p")).toBeInViewport();
});

// Saving writes the element's id into its page, which is no change to say.
// Traycer cloud shows the written page before it answers.
test("never says its page changed as a first comment is saved", async ({
  page,
}) => {
  await openAt(page, "?server=cloud");
  await pressComments(page, true);
  await mousePick(page, "#fresh");
  await expect(newComment(page)).toBeVisible();
  await draftText(page).fill(WORDS);
  const stop = await recordNotices(page);

  await draftBox(page)
    .getByRole("button", { name: "Comment", exact: true })
    .click();

  await expect(draftBox(page)).toHaveCount(0);
  await expect(pageFrame(page).locator("#fresh")).toHaveAttribute(
    "data-tid",
    /./,
  );
  // Up to the frame that the saved comment takes the box away in.
  const said = await stop();
  const last = said.findLastIndex((says) => says !== NO_BOX);
  expect(said.slice(0, last + 1).filter((says) => says !== "")).toEqual([]);
});

/** Selects all of `element`'s text, which the open comment is then on. */
async function commentOnTextOf(page: Page, element: Locator): Promise<void> {
  const onElement = await draftLabel(page).textContent();
  await element.evaluate((node) => {
    const range = document.createRange();
    range.selectNodeContents(node);
    getSelection()?.removeAllRanges();
    getSelection()?.addRange(range);
  });
  await expect(draftLabel(page)).not.toHaveText(onElement ?? "");
}

// A page says where a text is again each time it lays out, which is no new
// press: the box stays on the side of the text that it opened on.
test("keeps a text's box under it through a scroll and a resize, down to the page's edge", async ({
  page,
}) => {
  await open(page);
  const text = pageFrame(page).locator("#deep");
  // Scrolls the page so that the text stands `from` under the top of its view.
  const scrollTextTo = (from: number): Promise<void> =>
    text.evaluate((element, top) => {
      scrollBy(0, element.getBoundingClientRect().top - top);
    }, from);
  await scrollTextTo(120);
  await pressComments(page, true);
  await mousePick(page, "#deep");
  await expect(newComment(page)).toBeVisible();
  await commentOnTextOf(page, text);
  await draftText(page).fill(WORDS);

  // How far the box is from 8px under the text, or from resting at the bottom
  // of the page's view where there is no room for that.
  const offPlace = async (): Promise<number> => {
    const at = await draftBox(page).boundingBox();
    const view = await frameElement(page).boundingBox();
    if (at === null || view === null) return Number.POSITIVE_INFINITY;
    const textEnds = await text.evaluate((element) => {
      const range = document.createRange();
      range.selectNodeContents(element);
      return range.getBoundingClientRect().bottom;
    });
    const under = view.y + textEnds + 8;
    const lowest = view.y + view.height - 8 - at.height;
    return Math.abs(at.y - Math.min(under, lowest));
  };
  await expect.poll(offPlace).toBeLessThanOrEqual(1);
  const height = (await frameElement(page).boundingBox())?.height ?? 0;

  // In the middle, then with the text near the bottom, then high again.
  for (const top of [300, height - 70, 200]) {
    await scrollTextTo(top);
    await expect.poll(offPlace).toBeLessThanOrEqual(1);
  }
  await page.setViewportSize({ width: 700, height: 640 });
  await expect.poll(offPlace).toBeLessThanOrEqual(1);
});

// Nothing says where an element that is not drawn would be, though it is there.
// An outline where it was would be around what has taken its place.
test("says out of view, with no arrow and no outline, while its element is in a closed fold, its box where it was", async ({
  page,
}) => {
  await open(page);
  const fold = pageFrame(page).locator("details#fold");
  const setOpen = (isOpen: boolean): Promise<void> =>
    fold.evaluate((element, open) => {
      element.toggleAttribute("open", open);
    }, isOpen);
  await setOpen(true);
  await pressComments(page, true);
  await mousePick(page, "#fold p");
  await expect(newComment(page)).toBeVisible();
  await draftText(page).fill(WORDS);
  await expect.poll(() => offUnder(page, "#fold p")).toBeLessThanOrEqual(1);
  const before = await draftBox(page).boundingBox();
  const ringOff = (): Promise<number> =>
    boxDelta(page, selectionRing(page), "#fold p");
  await expect.poll(ringOff).toBeLessThanOrEqual(2);

  await setOpen(false);

  await expect.poll(() => lineSays(draftBox(page))).toEqual(NOT_SHOWN);
  await expect(selectionRing(page)).toHaveCount(0);
  expect(await draftBox(page).boundingBox()).toEqual(before);
  await expect(draftText(page)).toHaveText(WORDS);

  await setOpen(true);

  await expect.poll(() => lineSays(draftBox(page))).toEqual(IN_VIEW);
  await expect.poll(() => offUnder(page, "#fold p")).toBeLessThanOrEqual(1);
  await expect.poll(ringOff).toBeLessThanOrEqual(2);
});

/** Where an element is put: in what, and with which styles of its own. */
interface Standing {
  /** The element goes where this has `data-here`. */
  readonly around: string;
  readonly style: string;
}

async function stand(
  page: Page,
  selector: string,
  { around, style }: Standing,
): Promise<void> {
  await pageFrame(page)
    .locator(selector)
    .evaluate(
      (element: HTMLElement, standing) => {
        const holder = document.createElement("div");
        element.before(holder);
        holder.innerHTML = standing.around;
        holder.querySelector("[data-here]")?.append(element);
        element.style.cssText += standing.style;
      },
      { around, style },
    );
}

/** Whether the browser finds the element at its middle. */
function seenAtMiddle(page: Page, selector: string): Promise<boolean> {
  return pageFrame(page)
    .locator(selector)
    .evaluate((element) => {
      const { left, top, width, height } = element.getBoundingClientRect();
      return element.contains(
        document.elementFromPoint(left + width / 2, top + height / 2),
      );
    });
}

const SHORT_LIST = "height:40px;overflow:hidden";
/** A list with room to scroll the element in it far past its top. */
const LIST = `<div data-list style="height:40px;overflow:auto"><div data-here></div><div style="height:3000px"></div></div>`;

function scrollList(page: Page, to: number): Promise<void> {
  return pageFrame(page)
    .locator("[data-list]")
    .evaluate((list, top) => {
      list.scrollTop = top;
    }, to);
}

test("says out of view, with no arrow, of an element its list is scrolled past, and points once its place has left the page", async ({
  page,
}) => {
  await commentOn(page, "#fresh");
  await stand(page, "#fresh", { around: LIST, style: "" });
  const says = (): Promise<LineSays> => lineSays(draftBox(page));

  await scrollList(page, 60);
  await expect.poll(says).toEqual(NOT_SHOWN);
  // Half of it back in the list.
  await scrollList(page, 23);
  await expect.poll(says).toEqual(IN_VIEW);
  await scrollList(page, 60);
  await expect.poll(says).toEqual(NOT_SHOWN);
  await scrollList(page, 0);
  await expect.poll(says).toEqual(IN_VIEW);
  // The list shuts over it, which moves nothing.
  const list = pageFrame(page).locator("[data-list]");
  await list.evaluate((element: HTMLElement) => {
    element.style.height = "0px";
  });
  await expect.poll(says).toEqual(NOT_SHOWN);
  await list.evaluate((element: HTMLElement) => {
    element.style.height = "40px";
  });
  await expect.poll(says).toEqual(IN_VIEW);

  await scrollList(page, 60);
  await expect.poll(says).toEqual(NOT_SHOWN);
  await draftLabel(page).click();
  await expect.poll(says).toEqual(IN_VIEW);
  expect(await seenAtMiddle(page, "#fresh")).toBe(true);
  await expect(draftText(page)).toBeFocused();

  // Above the page's view, where an arrow has a place to point to.
  await scrollList(page, 2000);
  await expectPointing(draftBox(page), 0);
});

// The browser calls an element that only touches an edge intersecting it, with
// none of it in view.
test("says out of view of an element that only touches the edge of its list, and not with a pixel of it back", async ({
  page,
}) => {
  await commentOn(page, "#fresh");
  // At the top of its list and 20 px high: scrolled by 20 it only touches it.
  await stand(page, "#fresh", {
    around: LIST,
    style: "margin:0;padding:0;height:20px",
  });
  const says = (): Promise<LineSays> => lineSays(draftBox(page));

  await scrollList(page, 20);
  await expect.poll(says).toEqual(NOT_SHOWN);

  await scrollList(page, 19);
  await expect.poll(says).toEqual(IN_VIEW);
});

// A shape goes by its whole drawing: WebKit 17 mistakes the shape itself.
test("does not say out of view of a shape its list is scrolled past while some of its drawing is still there", async ({
  page,
}) => {
  await openAt(page, "?drawing");
  await pressComments(page, true);
  await mousePick(page, "#shape");
  await expect(newComment(page)).toBeVisible();
  await draftText(page).fill(WORDS);
  const says = (): Promise<LineSays> => lineSays(draftBox(page));
  // The whole drawing is out of its list, the shape's place still in view.
  await scrollList(page, 310);
  await expect.poll(says).toEqual(NOT_SHOWN);

  // The shape is still past the list, and some of its drawing is back.
  await scrollList(page, 100);

  await expect.poll(says).toEqual(IN_VIEW);
  expect(await seenAtMiddle(page, "#shape")).toBe(false);
});

for (const shape of SHAPES_BEYOND_THEIR_DRAWING)
  test(`does not say out of view, on a page, of a shape ${shape.shape}, while its drawing is out of its list`, async ({
    page,
  }) => {
    await commentOn(page, "#top");
    const top = pageFrame(page).locator('[data-tid="top"]');
    await drawInstead(top, shape);
    const says = (): Promise<LineSays> => lineSays(draftBox(page));
    // As a drawing that ends at its box it is cut off, and said to be.
    await clipDrawing(top, "hidden");
    await expect.poll(says).toEqual(NOT_SHOWN);

    await clipDrawing(top, "visible");

    await expect.poll(says).toEqual(IN_VIEW);
  });

interface Rewrites {
  layouts: number;
  isDone: boolean;
}

interface RewriteWindow extends Window {
  __rewrites?: Rewrites;
}

/**
 * Has a script write the element with `tid` anew `times` over, under the same id
 * and as it was, and the app measure each new one. Each is left to be drawn
 * after `waitsFor` has asked after it, the comment's line where one is open.
 * Answers how often the page said its layout had changed meanwhile, and how
 * often the line asked after the element.
 */
async function rewriteElement(
  page: Page,
  {
    tid,
    times,
    waitsFor,
  }: {
    readonly tid: string;
    readonly times: number;
    readonly waitsFor: "line" | "any";
  },
): Promise<{ readonly layouts: number; readonly askedByLine: number }> {
  await page.evaluate(() => {
    const rewrites = { layouts: 0, isDone: false };
    Object.assign(window, { __rewrites: rewrites });
    window.addEventListener(
      "message",
      (
        event: MessageEvent<{
          readonly method?: unknown;
          readonly rewrite?: "start" | "next" | "done";
        } | null>,
      ) => {
        const { method, rewrite } = event.data ?? {};
        if (method === "traycer/canvas/layout") rewrites.layouts += 1;
        if (rewrite === "start") rewrites.layouts = 0;
        // The app asks again at once, rather than at its next poll.
        if (rewrite === "next") window.dispatchEvent(new Event("resize"));
        if (rewrite === "done") rewrites.isDone = true;
      },
    );
  });
  const askedByLine = await pageFrame(page)
    .locator("html")
    .evaluate(
      async (_, [id, count, asker]) => {
        let byLine = 0;
        let heard = (): void => undefined;
        window.addEventListener(
          "message",
          (
            event: MessageEvent<{
              readonly method?: unknown;
              readonly params?: {
                readonly tid?: unknown;
                readonly watchesSight?: unknown;
              };
            } | null>,
          ) => {
            const { method, params } = event.data ?? {};
            if (method !== "traycer/canvas/element-box" || params?.tid !== id)
              return;
            const isLine = params.watchesSight === true;
            if (isLine) byLine += 1;
            if (isLine || asker === "any") heard();
          },
        );
        // Long enough for what the browser sees of an element to be said.
        const drawn = async (): Promise<void> => {
          for (let frame = 0; frame < 4; frame += 1)
            await new Promise(requestAnimationFrame);
        };
        await drawn();
        window.parent.postMessage({ rewrite: "start" }, "*");
        for (let written = 0; written < count; written += 1) {
          const element = document.querySelector(`[data-tid="${id}"]`);
          const asked = new Promise<void>((resolve) => {
            heard = resolve;
          });
          element?.replaceWith(element.cloneNode(true));
          window.parent.postMessage({ rewrite: "next" }, "*");
          await asked;
          await drawn();
        }
        window.parent.postMessage({ rewrite: "done" }, "*");
        return byLine;
      },
      [tid, times, waitsFor] as const,
    );
  await page.waitForFunction(
    () => (window as RewriteWindow).__rewrites?.isDone === true,
  );
  const layouts = await page.evaluate(
    () => (window as RewriteWindow).__rewrites?.layouts ?? Number.NaN,
  );
  return { layouts, askedByLine };
}

const REWRITES = 30;

// A page's script can write an element anew many times over, where it was and as
// big. A word about its layout each time would have the app measure all it has
// on the page again, for nothing.
test("has a page say nothing of its layout as an element with a saved comment is written anew where it was", async ({
  page,
}) => {
  await open(page);
  await pressComments(page, true);
  await expect(page.locator("[data-comment-pin]").first()).toBeVisible();

  const { layouts } = await rewriteElement(page, {
    tid: "top",
    times: REWRITES,
    waitsFor: "any",
  });

  expect(layouts).toBe(0);
});

test("has a page say nothing of its layout as the element of an open comment is written anew, in view", async ({
  page,
}) => {
  await commentOn(page, "#top");

  const { layouts, askedByLine } = await rewriteElement(page, {
    tid: "top",
    times: REWRITES,
    waitsFor: "line",
  });

  expect(layouts).toBe(0);
  expect(askedByLine).toBeGreaterThanOrEqual(REWRITES);
  expect(await lineSays(draftBox(page))).toEqual(IN_VIEW);
});

/** A comment on `#top`, then put in a list that is scrolled past it. */
async function commentOutOfList(page: Page): Promise<void> {
  await commentOn(page, "#top");
  await stand(page, "#top", {
    around: `<div style="height:100px"></div>${LIST}`,
    style: "",
  });
  await scrollList(page, 60);
  await expect.poll(() => lineSays(draftBox(page))).toEqual(NOT_SHOWN);
}

/** The page's answers to the questions of the comment's line, in order. */
async function answersToLine(
  answers: () => Promise<readonly PlaceAnswer[]>,
): Promise<readonly PlaceAnswer[]> {
  return (await answers()).filter(({ watchesSight }) => watchesSight === true);
}

// A list can write its rows anew again and again, where they were. Each new one
// is as out of view as the one before, to the reader and to the page.
test("goes on saying out of view of a row written anew where it was, and its page says nothing", async ({
  page,
}) => {
  await commentOutOfList(page);
  const reports = await recordPageReports(page);
  const answers = await recordPlaceAnswers(page, pageFrame(page));
  const notices = await recordNotices(page);

  await rewriteElement(page, { tid: "top", times: 12, waitsFor: "line" });

  expect(await reports()).toEqual([]);
  const answered = await answersToLine(answers);
  expect(answered.length).toBeGreaterThanOrEqual(12);
  expect(answered.filter(({ cutOff }) => !cutOff)).toEqual([]);
  expect([...new Set(await notices())]).toEqual(["Out of view"]);
});

/**
 * Has the script of a page write the row in the list anew, where it is seen, and
 * then again at every picture if `everyPicture`.
 */
async function writeInView(
  page: Page,
  { everyPicture }: { readonly everyPicture: boolean },
): Promise<void> {
  await pageFrame(page)
    .locator("[data-list]")
    .evaluate((list: HTMLElement, isRedrawn) => {
      // Or the list would scroll to keep what it shows where it is.
      list.style.overflowAnchor = "none";
      const write = (): void => {
        const row = list.querySelector("#top");
        row?.replaceWith(row.cloneNode(true));
      };
      write();
      const seen = list.querySelector<HTMLElement>("#top");
      if (seen !== null) seen.style.marginTop = "60px";
      window.parent.postMessage({ mark: true }, "*");
      if (!isRedrawn) return;
      const drawAgain = (): void => {
        write();
        requestAnimationFrame(drawAgain);
      };
      requestAnimationFrame(drawAgain);
    }, everyPicture);
}

/**
 * The mark a page has posted, waited for: the post can still be on its way when
 * the script that made it has answered.
 */
async function markOf(
  reports: () => Promise<readonly PageReport[]>,
): Promise<PageReport> {
  const find = async (): Promise<PageReport | undefined> =>
    (await reports()).find(({ kind }) => kind === "mark");
  await expect.poll(find).toBeDefined();
  const mark = await find();
  if (mark === undefined) throw new Error("the page posted no mark");
  return mark;
}

// A second question can reach the page before its browser has drawn the new row,
// as while the window's edge is dragged.
test("goes on saying out of view of a row written anew, asked about twice before the page has drawn it", async ({
  page,
}) => {
  await installPollHold(page);
  await commentOutOfList(page);
  const answers = await recordPlaceAnswers(page, pageFrame(page));
  await holdPolls(page, true);
  const reports = await recordPageReports(page);
  const notices = await recordNotices(page);
  await pageFrame(page)
    .locator("#top")
    .evaluate((row) => {
      row.replaceWith(row.cloneNode(true));
    });

  // Two moves of the app within one picture.
  await page.evaluate(() => {
    window.dispatchEvent(new Event("resize"));
    window.dispatchEvent(new Event("resize"));
  });

  await expect
    .poll(async () => (await answersToLine(answers)).length)
    .toBeGreaterThanOrEqual(2);
  await painted(page);
  await painted(page);
  expect(await reports()).toEqual([]);
  expect(
    (await answersToLine(answers)).filter(({ cutOff }) => !cutOff),
  ).toEqual([]);
  expect([...new Set(await notices())]).toEqual(["Out of view"]);
});

// The page sees the new row once the line has asked after it, so until then the
// line goes on saying what it said of the old one.
test("drops the notice of a row written anew where it is seen, once its page has been asked and has seen it", async ({
  page,
}) => {
  await installPollHold(page);
  await commentOutOfList(page);
  const answers = await recordPlaceAnswers(page, pageFrame(page));
  await holdPolls(page, true);
  const reports = await recordPageReports(page);
  const kinds = async () => (await reports()).map(({ kind }) => kind);
  await writeInView(page, { everyPicture: false });
  const mark = await markOf(reports);
  await painted(page);
  await painted(page);
  expect(await kinds()).toEqual(["mark"]);

  // One question, as a resize of the app brings.
  await page.evaluate(() => window.dispatchEvent(new Event("resize")));

  await expect.poll(() => lineSays(draftBox(page))).toEqual(IN_VIEW);
  expect(await kinds()).toEqual(["mark", "sight"]);
  const [, sight] = await reports();
  expect(
    (await answersToLine(answers))
      .filter(
        ({ receipt }) => receipt > mark.receipt && receipt < sight.receipt,
      )
      .map(({ cutOff }) => cutOff),
  ).toEqual([true]);
});

// A list can draw its rows anew at every picture, so that the browser never gets
// to see one of them.
test("stops saying out of view of a row in view that its list draws anew at every picture", async ({
  page,
}) => {
  await commentOutOfList(page);
  const answers = await recordPlaceAnswers(page, pageFrame(page));
  const reports = await recordPageReports(page);

  await writeInView(page, { everyPicture: true });

  const mark = await markOf(reports);
  const since = async (): Promise<readonly PlaceAnswer[]> =>
    (await answersToLine(answers)).filter(
      ({ receipt }) => receipt > mark.receipt,
    );
  await expect
    .poll(async () => (await since()).length)
    .toBeGreaterThanOrEqual(4);
  // The first can still have the old row's answer.
  expect((await since()).slice(1).filter(({ cutOff }) => cutOff)).toEqual([]);
  await expect.poll(() => lineSays(draftBox(page))).toEqual(IN_VIEW);
  const notices = await recordNotices(page);
  const asked = (await since()).length;
  await expect
    .poll(async () => (await since()).length)
    .toBeGreaterThanOrEqual(asked + 2);
  expect((await notices()).filter((notice) => notice !== "")).toEqual([]);
});

/** A comment on `#top`, then made the second row of a list that shows both. */
async function commentInRows(page: Page): Promise<void> {
  await commentOn(page, "#top");
  await stand(page, "#top", {
    around: `<div data-list style="height:200px;overflow:hidden"><div data-other style="height:60px">Another row.</div><div data-here></div></div>`,
    style: "",
  });
}

/** Cuts the list off at `height`, which no scroll tells the app of. */
async function setListHeight(page: Page, height: number): Promise<void> {
  await pageFrame(page)
    .locator("[data-list]")
    .evaluate((list: HTMLElement, to) => {
      list.style.height = `${String(to)}px`;
    }, height);
}

/**
 * Has the list, `height` high from then on, give the commented row's id to its
 * other row, as a list that reuses its rows does.
 */
async function handIdOver(page: Page, height: number): Promise<void> {
  await pageFrame(page)
    .locator("[data-list]")
    .evaluate((list: HTMLElement, to) => {
      const held = list.querySelector<HTMLElement>('[data-tid="top"]');
      const other = list.querySelector<HTMLElement>("[data-other]");
      if (held === null || other === null) throw new Error("no two rows");
      list.style.height = `${String(to)}px`;
      held.dataset.tid = "gone";
      other.dataset.tid = "top";
      window.parent.postMessage({ mark: true }, "*");
    }, height);
}

test("says nothing of the row its list gives the id to, from what the page saw of the one that had it", async ({
  page,
}) => {
  await installPollHold(page);
  await commentInRows(page);
  const answers = await recordPlaceAnswers(page, pageFrame(page));
  await expect
    .poll(async () => (await answersToLine(answers)).at(-1))
    .toMatchObject({ cutOff: false });
  await holdPolls(page, true);
  const reports = await recordPageReports(page);
  const notices = await recordNotices(page);

  // The row that had the id goes out of view as the other takes it.
  await handIdOver(page, 40);
  const mark = await markOf(reports);
  await painted(page);
  await painted(page);

  expect((await reports()).map(({ kind }) => kind)).toEqual(["mark"]);
  await holdPolls(page, false);
  const since = async (): Promise<readonly PlaceAnswer[]> =>
    (await answersToLine(answers)).filter(
      ({ receipt }) => receipt > mark.receipt,
    );
  await expect
    .poll(async () => (await since()).length)
    .toBeGreaterThanOrEqual(2);
  expect((await since()).filter(({ cutOff }) => cutOff)).toEqual([]);
  expect((await notices()).filter((notice) => notice !== "")).toEqual([]);
});

test("drops the notice as a row in view takes the id of one that was cut off, told by the page before the line asks", async ({
  page,
}) => {
  await installPollHold(page);
  await commentInRows(page);
  await setListHeight(page, 40);
  await expect.poll(() => lineSays(draftBox(page))).toEqual(NOT_SHOWN);
  const answers = await recordPlaceAnswers(page, pageFrame(page));
  await expect
    .poll(async () => (await answersToLine(answers)).at(-1))
    .toMatchObject({ cutOff: true });
  await holdPolls(page, true);
  const reports = await recordPageReports(page);

  // The row that had the id comes into view as the other takes it.
  await handIdOver(page, 200);

  await expect.poll(() => lineSays(draftBox(page))).toEqual(IN_VIEW);
  const said = await reports();
  expect(said.map(({ kind }) => kind)).toEqual(["mark", "sight"]);
  const [mark, sight] = said;
  expect(
    (await answersToLine(answers)).filter(
      ({ receipt }) => receipt > mark.receipt && receipt < sight.receipt,
    ),
  ).toEqual([]);
  await holdPolls(page, false);
  await expect
    .poll(
      async () =>
        (await answersToLine(answers)).filter(
          ({ receipt }) => receipt > sight.receipt,
        ).length,
    )
    .toBeGreaterThanOrEqual(2);
  expect((await reports()).map(({ kind }) => kind)).toEqual(["mark", "sight"]);
});

test("has a page watch nothing once its comment is cancelled, and watch afresh for the next one there", async ({
  page,
}) => {
  answerConfirms(page).accept = true;
  await commentOn(page, "#top");
  await stand(page, "#top", {
    around: `<div data-list style="height:200px;overflow:hidden"><div style="height:60px"></div><div data-here></div></div>`,
    style: "",
  });
  await setListHeight(page, 40);
  await expect.poll(() => lineSays(draftBox(page))).toEqual(NOT_SHOWN);
  const document = pageFrame(page).locator("html");
  await document.evaluate(() => {
    window.addEventListener(
      "message",
      (event: MessageEvent<{ readonly method?: unknown } | null>) => {
        if (event.data?.method === "traycer/canvas/stop-watching-sight")
          window.document.documentElement.dataset.stopped = "";
      },
    );
  });

  await draftBox(page).getByRole("button", { name: "Cancel" }).click();

  await expect(draftBox(page)).toHaveCount(0);
  await expect(document).toHaveAttribute("data-stopped");
  const reports = await recordPageReports(page);
  for (let crossing = 0; crossing < 10; crossing += 1) {
    await setListHeight(page, crossing % 2 === 0 ? 200 : 40);
    await painted(page);
    await painted(page);
  }
  expect(await reports()).toEqual([]);

  // The last the page said of it was that it is cut off, which it is not now.
  await setListHeight(page, 200);
  const answers = await recordPlaceAnswers(page, pageFrame(page));
  await mousePick(page, "#top");
  await expect(newComment(page)).toBeVisible();
  await expect
    .poll(async () => (await answersToLine(answers)).length)
    .toBeGreaterThanOrEqual(2);
  expect((await answersToLine(answers)).filter(({ cutOff }) => cutOff)).toEqual(
    [],
  );
  expect(await lineSays(draftBox(page))).toEqual(IN_VIEW);

  await setListHeight(page, 40);

  await expect.poll(() => lineSays(draftBox(page))).toEqual(NOT_SHOWN);
});

// What an element with no box, or no size, of its own shows can stand anywhere,
// whatever list the element itself is past the view of: here what it shows is
// placed outside the list, as a popup on an anchor is.
for (const own of [
  { lacks: "box", style: "display:contents" },
  { lacks: "size", style: "width:0;height:0;padding:0" },
])
  test(`does not say out of view of an element with no ${own.lacks} of its own, whose content is seen outside its list`, async ({
    page,
  }) => {
    await commentOn(page, "#top");
    await stand(page, "#top", {
      around: `<div style="${SHORT_LIST}"><div style="height:100px"></div><div data-here></div></div>`,
      style: "",
    });
    const says = (): Promise<LineSays> => lineSays(draftBox(page));
    // Out of view first, so that the line has to change for what follows.
    await expect.poll(says).toEqual(NOT_SHOWN);

    await pageFrame(page)
      .locator("#top")
      .evaluate((element: HTMLElement, style) => {
        const shown = document.createElement("span");
        shown.dataset.shown = "";
        shown.style.cssText = "position:absolute;top:300px;left:16px";
        shown.append(...element.childNodes);
        element.append(shown);
        element.style.cssText += style;
      }, own.style);

    await expect.poll(says).toEqual(IN_VIEW);
    expect(await seenAtMiddle(page, "#top [data-shown]")).toBe(true);
  });

// Its pin has nowhere to stand either, and where it was stands the next
// paragraph, which the pin would seem to be on.
for (const commented of [
  {
    what: "a saved comment",
    query: "",
    write: () => Promise.resolve(),
    pinnedOn: boxInPage,
  },
  {
    what: "a saved comment on words",
    // Only this one saves a comment on words.
    query: "?savesInBackground",
    write: (page: Page) =>
      commentOnTextOf(page, pageFrame(page).locator("#fold p")),
    pinnedOn: textInPage,
  },
])
  test(`takes the pin of ${commented.what} off the page as its fold closes, and puts it back as it opens`, async ({
    page,
  }) => {
    await openAt(page, commented.query);
    const fold = pageFrame(page).locator("details#fold");
    const setOpen = (isOpen: boolean): Promise<void> =>
      fold.evaluate((element, open) => {
        element.toggleAttribute("open", open);
      }, isOpen);
    await setOpen(true);
    await pressComments(page, true);
    await mousePick(page, "#fold p");
    await expect(newComment(page)).toBeVisible();
    await commented.write(page);
    await draftText(page).fill(WORDS);
    await sendComment(page).click();
    await expect(draftBox(page)).toHaveCount(0);
    const pin = await savedPin(page);
    const offPlace = async (): Promise<number> =>
      pinOff(pin, await commented.pinnedOn(page, "#fold p"));
    await expect.poll(offPlace).toBeLessThanOrEqual(2);

    await setOpen(false);

    await expect(pin).toHaveCount(0);

    await setOpen(true);

    await expect.poll(offPlace).toBeLessThanOrEqual(2);
  });

// The box stays in a tile too narrow for it where its element is, narrowing.
// Raised over the window, the page leaves the tile, and the box goes with it.
test("keeps the box in its tile as the tile narrows, and under its element as the page is expanded", async ({
  page,
}) => {
  await open(page);
  await pressComments(page, true);
  await mousePick(page, "#fresh");
  await expect(newComment(page)).toBeVisible();
  await draftText(page).fill(WORDS);
  await expect.poll(() => boxOffOutline(page)).toBeLessThanOrEqual(1);

  await page.evaluate(() => {
    const tile = document.querySelector<HTMLElement>("#root");
    if (tile !== null) tile.style.width = "300px";
  });

  // Held off both edges of the tile, so no longer under the element's left.
  await expect
    .poll(async () => {
      const at = await draftBox(page).boundingBox();
      return at === null ? null : [at.x, at.x + at.width];
    })
    .toEqual([8, 292]);

  await page.getByRole("button", { name: "Expand" }).click();

  await expect(page.getByRole("button", { name: "Close" })).toBeVisible();
  await expect.poll(() => boxOffOutline(page)).toBeLessThanOrEqual(1);
  await expect(draftText(page)).toHaveText(WORDS);
});

test.describe("on a touch screen", () => {
  test.use({ hasTouch: true });

  // Guards one question per tap with no mouse: no hover exists, so the pointer
  // never enters the page, and the tap's pick is what asks.
  test("a tap on another element asks exactly once", async ({ page }) => {
    const answers = answerConfirms(page);
    await open(page);
    await commentsToggle(page).tap();
    await expect(commentsToggle(page)).toHaveAttribute("aria-pressed", "true");
    await gesture(
      page,
      "#top",
      () => tap(page, "#top"),
      () => expect(newComment(page)).toBeVisible(),
    );
    await draftText(page).fill(WORDS);
    await expect(draftText(page)).toHaveText(WORDS);

    await gesture(
      page,
      "#top",
      () => tap(page, "#fresh"),
      () => expectQuestions(answers, 1),
    );

    await expect(draftText(page)).toHaveText(WORDS);
  });
});
