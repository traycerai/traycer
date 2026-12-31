import {
  expect,
  test,
  type JSHandle,
  type Locator,
  type Page,
} from "@playwright/test";

import { fixture, type Point, nextFrames } from "./support/fixtures.ts";

// The Git diff's in-place editor, on the real Pierre diff renderer in Chrome.
//
// The diff paints inside a shadow root, its context expanders are buttons the
// patched `@pierre/diffs` adds a collapse control to, and its editor is a
// `contenteditable` layered over the painted lines with its own caret and
// selection overlay. Whether a click lands the caret on the line it hit,
// whether a drag / double-click / triple-click selection is still there once
// the gesture has settled, whether a keystroke survives autosave's refetch and
// a tile resize with the SAME editor still focused - all of that is layout and
// input dispatch, and jsdom has neither. Each case gets its own page
// load:
//
//   - end-of-file context expands, collapses and expands again;
//   - fully expanded context offers its collapse control and no expander;
//   - click-to-edit keeps drag, double-click and whole-line selections;
//   - keystrokes land, and focus and caret survive autosave and a resize;
//   - keys typed the moment the editor attaches land in order, the caret
//     after them;
//   - a failed redraw leaves the next insertion and autosave in order;
//   - Use disk discards edited rows in tracked and new files across tiles
//     even before Git reports a new comparison;
//   - readers reuse highlights without picking up another editor's draft;
//   - a recovered draft is on screen and takes the next key, also in conflict
//     with a file that has other lines.
//
// The input is real: mouse gestures and key presses dispatched by Chrome, not
// simulated events.

const LINE_30 = '[data-additions] [data-content] > [data-line="30"]';
const TRAILING_EXPANDER = "[data-separator-last] [data-expand-button]";
// An expand control, which the collapse control (also a `data-expand-button`)
// is not.
const EXPANDER = "[data-expand-button]:not([data-collapse-button])";
// How long a selection must keep existing once its gesture has landed. The
// claim IS about time (a rerender after the pointer gesture used to clear it),
// so this is a window, not a synchronisation sleep.
const DRAG_SELECTION_HOLD_MS = 1000;
const CLICK_SELECTION_HOLD_MS = 500;
// Frames the caret, its line and the scroll offset must hold still for before
// a resize reading is taken.
const STABLE_FRAMES = 10;

test.use({ viewport: { width: 1000, height: 800 } });

function diffRoot(page: Page): Locator {
  return page.locator("#tile diffs-container");
}

function lineThirty(page: Page): Locator {
  return diffRoot(page).locator(LINE_30);
}

function selectionRanges(page: Page): Locator {
  return diffRoot(page).locator("[data-selection-range]");
}

function testState(page: Page): Locator {
  return page.locator("#test-state");
}

async function openDiff(page: Page): Promise<void> {
  await page.goto(fixture("diff-edit-focus"));
  await expect(
    diffRoot(page).locator(
      '[data-additions] [data-content] > [data-line="24"]',
    ),
    "the painted split diff",
  ).toBeAttached();
}

async function expandTrailingContext(page: Page): Promise<void> {
  await diffRoot(page).locator(TRAILING_EXPANDER).first().click();
  await expect(
    lineThirty(page),
    "the expanded trailing context",
  ).toBeAttached();
}

async function reexpandAfterUseDisk(page: Page): Promise<void> {
  // Detaching the editor leaves the expanded rows until the patch redraws.
  await expect(lineThirty(page)).toHaveCount(0);
  await expandTrailingContext(page);
}

/** The editable line's click point: 120px in, or the middle of a narrower line. */
async function lineClickPoint(page: Page): Promise<Point> {
  await page.evaluate((selector) => {
    const line = document
      .querySelector("diffs-container")
      ?.shadowRoot?.querySelector(selector);
    if (!(line instanceof HTMLElement)) {
      throw new Error("the editable line is missing");
    }
    line.scrollIntoView({ block: "center" });
  }, LINE_30);
  await nextFrames(page, 2);
  const box = await lineThirty(page).boundingBox();
  if (box === null) throw new Error("the editable line has no layout box");
  return {
    x: box.x + Math.min(120, box.width / 2),
    y: box.y + box.height / 2,
  };
}

interface OpenEditor {
  readonly host: JSHandle<Element | null>;
  readonly clickPoint: Point;
}

/**
 * Expands the trailing context, clicks the editable line and resolves on the
 * first frame the editor has attached: `contenteditable` focused inside the
 * SAME `diffs-container`, its caret painted. A user who clicks and types at
 * once starts typing on that frame, so nothing here waits past it - an
 * attached editor has to take input from its first frame.
 */
async function openEditor(page: Page): Promise<OpenEditor> {
  await openDiff(page);
  await expandTrailingContext(page);
  const host = await page.evaluateHandle(() =>
    document.querySelector("diffs-container"),
  );
  const clickPoint = await lineClickPoint(page);
  await page.mouse.click(clickPoint.x, clickPoint.y);
  // Polled every frame, not on `expect.poll`'s widening interval, so the
  // caller's next input follows the attach within a frame.
  await page.waitForFunction(
    (hostElement) => {
      const current = document.querySelector("diffs-container");
      return (
        current === hostElement &&
        current?.shadowRoot?.activeElement?.getAttribute("contenteditable") ===
          "true" &&
        current.shadowRoot.querySelector("[data-caret]") !== null
      );
    },
    host,
    { polling: "raf" },
  );
  return { host, clickPoint };
}

/**
 * The fewest `[data-selection-range]` overlays seen on any frame of a window.
 * Zero anywhere in it means the selection the gesture made was cleared again.
 */
async function fewestSelectionRanges(
  page: Page,
  windowMs: number,
): Promise<number> {
  return page.evaluate(async (durationMs) => {
    const root = document.querySelector("diffs-container")?.shadowRoot;
    if (root === null || root === undefined) {
      throw new Error("diffs-container has no shadow root");
    }
    const count = (): number =>
      root.querySelectorAll("[data-selection-range]").length;
    let fewest = count();
    const start = performance.now();
    while (performance.now() - start < durationMs) {
      await new Promise<void>((resolve) => {
        requestAnimationFrame(() => {
          resolve();
        });
      });
      fewest = Math.min(fewest, count());
    }
    return fewest;
  }, windowMs);
}

/**
 * A selection made by a gesture has to (1) exist once the gesture has landed
 * and (2) still exist after it has settled.
 */
async function expectSelectionToSurvive(
  page: Page,
  gesture: string,
  windowMs: number,
): Promise<void> {
  await expect(
    selectionRanges(page).first(),
    `${gesture} selection disappeared after the pointer gesture settled`,
  ).toBeAttached();
  expect(
    await fewestSelectionRanges(page, windowMs),
    `${gesture} selection disappeared after the pointer gesture settled`,
  ).toBeGreaterThan(0);
}

/** A plain click collapses the selection, ready for the next gesture. */
async function collapseSelection(page: Page, point: Point): Promise<void> {
  await page.mouse.click(point.x, point.y);
  await expect(
    selectionRanges(page),
    "the selection to collapse for the next gesture",
  ).toHaveCount(0);
}

interface EditorSnapshot {
  readonly lineText: string;
  readonly editableText: string;
  readonly caretOffset: number;
  readonly insertedEnd: number | null;
  readonly caretLeft: number;
  readonly caretVisible: boolean;
  readonly scrollTop: number;
  readonly focused: boolean;
  readonly sameHost: boolean;
  readonly changeCount: number;
  readonly blurCount: number;
  readonly attachCount: number;
  readonly contentsSettledCount: number;
  readonly workerQuiet: boolean;
  readonly writeCount: number;
  readonly comparisonIdentity: string;
  readonly activationError: string;
}

/** The editor's caret, focus and counters, all read in one evaluation. */
async function snapshot(
  page: Page,
  host: JSHandle<Element | null>,
): Promise<EditorSnapshot> {
  return page.evaluate(
    ([hostElement, selector]): EditorSnapshot => {
      const need = <T>(value: T | null | undefined, what: string): T => {
        if (value === null || value === undefined) {
          throw new Error(
            `Could not capture diff editor snapshot: ${what} is missing (diffs-container, target line, caret, viewport, or #test-state)`,
          );
        }
        return value;
      };
      const current = need(
        document.querySelector<HTMLElement>("diffs-container"),
        "diffs-container",
      );
      const root = need(current.shadowRoot, "the shadow root");
      const line = need(root.querySelector<HTMLElement>(selector), "the line");
      const caret = need(
        root.querySelector<HTMLElement>("[data-caret]"),
        "the caret",
      );
      const viewport = need(
        document.querySelector<HTMLElement>("[data-diffs-host] > div"),
        "the viewport",
      );
      const state = need(
        document.querySelector<HTMLElement>("#test-state"),
        "#test-state",
      );
      const lineRect = line.getBoundingClientRect();
      const caretRect = caret.getBoundingClientRect();
      const viewportRect = viewport.getBoundingClientRect();
      // The insertion can wrap onto a second visual row in a narrow split pane.
      // Compare the glyph's position to the first glyph to exclude font leading.
      const walker = document.createTreeWalker(line, NodeFilter.SHOW_TEXT);
      const range = document.createRange();
      let firstTop: number | undefined;
      let inserted: DOMRect | undefined;
      for (
        let node = walker.nextNode();
        node !== null;
        node = walker.nextNode()
      ) {
        if (!(node instanceof Text) || node.length === 0) continue;
        range.selectNodeContents(node);
        firstTop ??= range.getBoundingClientRect().top;
        const index = node.data.indexOf("x");
        if (index === -1) continue;
        range.setStart(node, index);
        range.setEnd(node, index + 1);
        inserted = range.getBoundingClientRect();
        break;
      }
      const wrappedOffset = inserted
        ? inserted.top - need(firstTop, "the first glyph")
        : 0;
      return {
        lineText: line.textContent,
        editableText:
          root.querySelector('[contenteditable="true"]')?.textContent ?? "",
        caretOffset: caretRect.top - lineRect.top - wrappedOffset,
        insertedEnd: inserted?.right ?? null,
        caretLeft: caretRect.left,
        caretVisible:
          caretRect.top >= viewportRect.top - 1 &&
          caretRect.bottom <= viewportRect.bottom + 1,
        scrollTop: viewport.scrollTop,
        focused:
          document.activeElement === current &&
          root.activeElement?.getAttribute("contenteditable") === "true",
        sameHost: current === hostElement,
        changeCount: Number(state.getAttribute("data-change-count")),
        blurCount: Number(state.getAttribute("data-blur-count")),
        attachCount: Number(state.getAttribute("data-attach-count")),
        contentsSettledCount: Number(
          state.getAttribute("data-contents-settled-count"),
        ),
        workerQuiet: state.getAttribute("data-worker-quiet") === "true",
        writeCount: Number(state.getAttribute("data-write-count")),
        comparisonIdentity:
          state.getAttribute("data-comparison-identity") ?? "",
        activationError: state.getAttribute("data-activation-error") ?? "",
      };
    },
    [host, LINE_30] as const,
  );
}

/**
 * Resolves once the editable line, the caret and the scroll offset have held
 * still for `STABLE_FRAMES` frames in a row: the editor re-anchors its caret
 * on a resize a frame or more after the layout moves, and a reading taken
 * mid-move is a reading of nothing.
 */
async function waitForStableCaret(page: Page): Promise<void> {
  await page.evaluate(
    async ([selector, stableFrames]) => {
      const root = document.querySelector("diffs-container")?.shadowRoot;
      const viewport = document.querySelector("[data-diffs-host] > div");
      if (
        root === null ||
        root === undefined ||
        !(viewport instanceof HTMLElement)
      ) {
        throw new Error("the diff viewport is missing");
      }
      const read = (): string => {
        const line = root.querySelector(selector)?.getBoundingClientRect();
        const caret = root
          .querySelector("[data-caret]")
          ?.getBoundingClientRect();
        return JSON.stringify([
          line?.top,
          line?.left,
          caret?.top,
          caret?.left,
          viewport.scrollTop,
          viewport.clientWidth,
        ]);
      };
      let last = read();
      let stable = 0;
      for (let frame = 0; stable < stableFrames; frame += 1) {
        if (frame > 600) throw new Error("the caret never held still");
        await new Promise<void>((resolve) => {
          requestAnimationFrame(() => {
            resolve();
          });
        });
        const next = read();
        stable = next === last ? stable + 1 : 0;
        last = next;
      }
    },
    [LINE_30, STABLE_FRAMES] as const,
  );
}

test("end-of-file context expands, collapses and expands again", async ({
  page,
}) => {
  await openDiff(page);
  const root = diffRoot(page);

  await expect(
    root.locator("[data-expand-button]").first(),
    "collapsed context is not expandable before the diff is edited",
  ).toBeAttached();
  await expect(
    root.locator(TRAILING_EXPANDER).first(),
    "trailing EOF context has no expander",
  ).toBeAttached();

  await root.locator(TRAILING_EXPANDER).first().click();
  await expect(
    lineThirty(page),
    "the expanded trailing context",
  ).toBeAttached();
  await expect(
    root.locator(`[data-separator-last] ${EXPANDER}`).first(),
    "partial context expansion lost its remaining expander",
  ).toBeAttached();

  const collapse = root.locator("[data-collapse-button]").first();
  await expect(
    collapse,
    "expanded context has no collapse control",
  ).toHaveJSProperty("tagName", "BUTTON");
  await expect(
    collapse,
    "expanded context has no collapse control",
  ).toHaveAttribute("aria-label", "Collapse expanded lines");

  await collapse.click();
  await expect(lineThirty(page), "the collapsed trailing context").toHaveCount(
    0,
  );

  await root.locator(TRAILING_EXPANDER).first().click();
  await expect(
    lineThirty(page),
    "the re-expanded trailing context",
  ).toBeAttached();
});

test("fully expanded context offers its collapse control and no expander", async ({
  page,
}) => {
  await openDiff(page);
  const root = diffRoot(page);
  // The 20 lines above the hunk: one expand shows all of them, which leaves
  // the region's separator nothing to expand and only a collapse to offer.
  const leading = root.locator("[data-separator-first]");
  const lineOne = root.locator(
    '[data-additions] [data-content] > [data-line="1"]',
  );

  await leading.locator("[data-expand-button]").first().click();
  await expect(lineOne, "the expanded leading context").toBeAttached();
  await expect(
    leading.locator("[data-separator-content]").first(),
    "the fully expanded region's separator",
  ).toHaveText("Collapse expanded lines");
  await expect(
    leading.locator(EXPANDER),
    "a fully expanded region still offers an expander with nothing to expand",
  ).toHaveCount(0);

  // The 193 lines below it are more than one expand shows; a shift-click
  // expands them all. After that nothing in the file is left to expand.
  await root
    .locator(TRAILING_EXPANDER)
    .first()
    .click({ modifiers: ["Shift"] });
  await expect(
    root.locator('[data-additions] [data-content] > [data-line="220"]'),
    "the fully expanded trailing context",
  ).toBeAttached();
  await expect(
    root.locator(EXPANDER),
    "a fully expanded file still offers an expander with nothing to expand",
  ).toHaveCount(0);

  await leading.locator("button[data-collapse-button]").first().click();
  await expect(lineOne, "the collapsed leading context").toHaveCount(0);
  await expect(
    leading.locator(EXPANDER).first(),
    "the collapsed region lost its expander",
  ).toBeAttached();
});

test("click-to-edit keeps drag, double-click and whole-line selections", async ({
  page,
}) => {
  const { clickPoint } = await openEditor(page);

  const box = await lineThirty(page).boundingBox();
  if (box === null) throw new Error("the editable line has no layout box");
  const middle = box.y + box.height / 2;

  // A drag across the line: a selection must exist while the button is down
  // and still exist once the gesture has settled.
  await page.mouse.move(box.x + 24, middle);
  await page.mouse.down();
  await page.mouse.move(box.x + 128, middle);
  const during = await selectionRanges(page).count();
  await page.mouse.up();
  expect(during, "mouse drag never created a selection").toBeGreaterThan(0);
  await expectSelectionToSurvive(page, "mouse-drag", DRAG_SELECTION_HOLD_MS);

  await collapseSelection(page, clickPoint);
  await page.mouse.click(clickPoint.x, clickPoint.y, { clickCount: 2 });
  await expectSelectionToSurvive(page, "double-click", CLICK_SELECTION_HOLD_MS);

  await collapseSelection(page, clickPoint);
  await page.mouse.click(clickPoint.x, clickPoint.y, { clickCount: 3 });
  await expectSelectionToSurvive(page, "whole-line", CLICK_SELECTION_HOLD_MS);
});

test("keystrokes land, and focus and caret survive autosave and a resize", async ({
  page,
}) => {
  const { host } = await openEditor(page);
  const state = testState(page);

  const attached = await snapshot(page, host);
  await page.keyboard.press("x");
  await expect(state, "the first physical keystroke").toHaveAttribute(
    "data-change-count",
    "1",
  );
  // The line itself, not the whole editable: the editable's text carries the
  // separators' own "Expand all" / "expanded lines" labels, so it contains an
  // "x" before anything is typed.
  await expect(
    lineThirty(page),
    "the first keystroke to appear in the editor",
  ).toContainText("x");
  const afterFirstKey = await snapshot(page, host);

  await expect(state, "autosave to write the draft").toHaveAttribute(
    "data-write-count",
    "1",
  );
  await expect
    .poll(
      async () =>
        Number(await state.getAttribute("data-contents-settled-count")),
      { message: "the post-save contents refetch to settle" },
    )
    .toBeGreaterThanOrEqual(2);
  await expect(
    state,
    "the post-commit WorkerPool quiet signal",
  ).toHaveAttribute("data-worker-quiet", "true");
  const afterAckWindow = await snapshot(page, host);

  await page.evaluate(() => {
    const tile = document.querySelector("#tile");
    if (tile instanceof HTMLElement) tile.style.width = "360px";
  });
  await expect
    .poll(
      () =>
        page.evaluate(
          () => document.querySelector("[data-diffs-host] > div")?.clientWidth,
        ),
      { message: "the tile to take its narrower width" },
    )
    .toBeLessThanOrEqual(360);
  await waitForStableCaret(page);
  const afterResize = await snapshot(page, host);

  await page.keyboard.press("y");
  await expect(state, "the post-resize physical keystroke").toHaveAttribute(
    "data-change-count",
    "2",
  );
  await nextFrames(page, 2);
  const afterSecondKey = await snapshot(page, host);

  await test.info().attach("editor-snapshots", {
    body: JSON.stringify(
      { attached, afterFirstKey, afterAckWindow, afterResize, afterSecondKey },
      null,
      2,
    ),
    contentType: "application/json",
  });

  expect
    .soft(
      Math.abs(attached.caretOffset),
      `caret is offset from its line by ${String(attached.caretOffset)}px`,
    )
    .toBeLessThanOrEqual(1);
  expect
    .soft(
      afterFirstKey.focused && afterFirstKey.sameHost,
      "the first keystroke did not retain the focused editor host",
    )
    .toBe(true);
  expect
    .soft(
      afterFirstKey.caretLeft,
      "the first keystroke did not advance the caret",
    )
    .toBeGreaterThan(attached.caretLeft);
  expect
    .soft(
      afterFirstKey.attachCount,
      `editor attached ${String(afterFirstKey.attachCount)} time(s) after the first keystroke`,
    )
    .toBe(1);
  expect
    .soft(
      afterAckWindow.attachCount,
      `editor attached ${String(afterAckWindow.attachCount)} time(s) after the post-save window`,
    )
    .toBe(1);
  expect
    .soft(
      afterAckWindow.caretLeft,
      "the caret returned toward the original click column after the post-save window",
    )
    .toBeGreaterThanOrEqual(afterFirstKey.caretLeft);
  expect
    .soft(
      afterAckWindow.focused && afterAckWindow.sameHost,
      "the post-save window did not retain the focused editor host",
    )
    .toBe(true);
  expect
    .soft(
      afterResize.attachCount,
      `editor attached ${String(afterResize.attachCount)} time(s) after width resize`,
    )
    .toBe(1);
  expect
    .soft(
      afterResize.caretVisible,
      "the caret is outside the tile viewport after width resize",
    )
    .toBe(true);
  expect
    .soft(
      Math.abs(afterResize.caretOffset),
      `caret is offset from its line by ${String(afterResize.caretOffset)}px after width resize`,
    )
    .toBeLessThanOrEqual(1);
  if (afterResize.insertedEnd === null)
    throw new Error("Missing inserted x after resize");
  expect
    .soft(
      Math.abs(afterResize.caretLeft + 1 - afterResize.insertedEnd),
      "the caret should follow the inserted x in the resized pane",
    )
    .toBeLessThanOrEqual(1);
  expect
    .soft(
      Math.abs(afterSecondKey.scrollTop - afterResize.scrollTop),
      `the next keystroke moved scrollTop by ${String(afterSecondKey.scrollTop - afterResize.scrollTop)}px`,
    )
    .toBeLessThanOrEqual(1);
  expect
    .soft(
      afterSecondKey.focused && afterSecondKey.sameHost,
      "the post-resize keystroke did not retain the focused editor host",
    )
    .toBe(true);
  expect
    .soft(
      afterSecondKey.attachCount,
      `editor attached ${String(afterSecondKey.attachCount)} time(s) after the post-resize keystroke`,
    )
    .toBe(1);
  expect
    .soft(
      afterSecondKey.caretLeft,
      "the post-resize keystroke did not move the caret",
    )
    .not.toBe(afterResize.caretLeft);
  expect
    .soft(
      afterSecondKey.blurCount,
      `the editor emitted ${String(afterSecondKey.blurCount)} blur event(s)`,
    )
    .toBe(0);
  expect
    .soft(
      afterSecondKey.activationError,
      `activation failed: ${afterSecondKey.activationError}`,
    )
    .toBe("");
});

/** Where the painted caret sits on the editable line, read off the layout. */
interface LineCaret {
  /** The line's painted text. */
  readonly lineText: string;
  /** The character boundary on the line nearest the painted caret. */
  readonly character: number;
  /** How far, in CSS px, the painted caret is from that boundary. */
  readonly distance: number;
}

async function lineCaret(page: Page): Promise<LineCaret> {
  return page.evaluate((selector): LineCaret => {
    const root = document.querySelector("diffs-container")?.shadowRoot;
    const line = root?.querySelector<HTMLElement>(selector);
    const caret = root?.querySelector<HTMLElement>("[data-caret]");
    if (
      line === null ||
      line === undefined ||
      caret === null ||
      caret === undefined
    ) {
      throw new Error("the editable line or its painted caret is missing");
    }
    const texts: Text[] = [];
    const walker = document.createTreeWalker(line, NodeFilter.SHOW_TEXT);
    let node = walker.nextNode();
    while (node !== null) {
      if (node instanceof Text) texts.push(node);
      node = walker.nextNode();
    }
    const lineText = texts.map((text) => text.data).join("");
    if (lineText.length === 0) throw new Error("the editable line is empty");
    const characterBox = (index: number): DOMRect => {
      let offset = index;
      for (const text of texts) {
        if (offset < text.length) {
          const range = document.createRange();
          range.setStart(text, offset);
          range.setEnd(text, offset + 1);
          return range.getBoundingClientRect();
        }
        offset -= text.length;
      }
      throw new Error(`the line has no character ${String(index)}`);
    };
    const boundaryX = (character: number): number =>
      character < lineText.length
        ? characterBox(character).left
        : characterBox(lineText.length - 1).right;
    const caretBox = caret.getBoundingClientRect();
    const caretX = caretBox.left + caretBox.width / 2;
    let character = 0;
    let distance = Number.POSITIVE_INFINITY;
    for (let boundary = 0; boundary <= lineText.length; boundary += 1) {
      const gap = Math.abs(boundaryX(boundary) - caretX);
      if (gap < distance) {
        character = boundary;
        distance = gap;
      }
    }
    return { lineText, character, distance };
  }, LINE_30);
}

// A user who clicks a line and types at once is typing into an editor that
// attached a frame or two earlier. `openEditor` hands over on the first frame
// the editor is focused with its caret painted, and the keys follow straight
// away. The editor used to receive a highlighter without the file's grammar
// and load it only in its tokenizer's 500ms-debounced warm-up; each key typed
// before then was written into the document but threw before the caret
// advanced or the line repainted, so "ab" was stored as "ba".
test("keys typed the moment the editor attaches land in order, the caret after them", async ({
  page,
}) => {
  const typed = "ab";
  await openEditor(page);
  const attached = await lineCaret(page);
  await page.keyboard.type(typed);
  await expect(
    testState(page),
    "every typed key to reach the editor",
  ).toHaveAttribute("data-change-count", String(typed.length));
  await nextFrames(page, 2);
  const afterTyping = await lineCaret(page);

  expect
    .soft(
      afterTyping.lineText,
      `the keys typed as the editor attached are not on the line in the order "${typed}"`,
    )
    .toBe(
      attached.lineText.slice(0, attached.character) +
        typed +
        attached.lineText.slice(attached.character),
    );
  expect(
    afterTyping.character,
    `the caret sits at character ${String(afterTyping.character)} (${afterTyping.distance.toFixed(1)}px off it), not after the typed "${typed}"`,
  ).toBe(attached.character + typed.length);
});

test("a redraw failure in an editable diff preserves the next insertion and autosave", async ({
  page,
}) => {
  await openEditor(page);
  const { lineText, character } = await lineCaret(page);
  const expected =
    lineText.slice(0, character) + "abc" + lineText.slice(character);
  const errors: string[] = [];
  page.on("console", (msg) => {
    if (msg.text().includes("[diffs/editor] redraw failed"))
      errors.push(msg.text());
  });
  await lineThirty(page).evaluate((line) => {
    const replace = line.replaceChildren.bind(line);
    line.replaceChildren = () => {
      line.replaceChildren = replace;
      throw new Error("test diff redraw failed");
    };
  });
  await page.keyboard.type("abc");
  await expect(testState(page)).toHaveAttribute("data-line", expected);
  await expect(lineThirty(page)).toHaveText(expected);
  await expect(testState(page)).toHaveAttribute("data-saved-line", expected);
  expect(errors).toHaveLength(1);
});

for (const [layout, rewrite] of [
  ["split", "shorter"],
  ["unified", "longer"],
  ["split", "shifted"],
  ["split", "restored"],
]) {
  test(`clicking a ${layout} diff edits and saves the ${rewrite} file before Git refreshes`, async ({
    page,
  }) => {
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await page.goto(fixture("diff-edit-focus") + `?${layout}`);
    const line = diffRoot(page)
      .locator('[data-content] > [data-line="24"]')
      .filter({ hasText: "new value" });
    const clicked = "const editedValue = 'new value';";
    await expect(line).toHaveText(clicked);

    // The worktree changes while Git still shows the original patch.
    const state = testState(page);
    const original = await state.getAttribute("data-saved");
    if (!original) throw new Error("Missing fixture file");
    const lines = original.split("\n");
    if (rewrite === "shorter") lines.length = 24;
    if (rewrite === "longer") lines.push("const added = true;");
    if (rewrite === "shifted") {
      lines.pop();
      lines.unshift("const added = true;");
    }
    if (rewrite === "restored")
      lines[23] = clicked.replace("new value", "old value");
    const disk = lines.join("\n");
    await page
      .locator("#rewrite")
      .evaluate((button: HTMLButtonElement, contents) => {
        button.dataset.contents = contents;
        button.click();
      }, disk);
    await line.click({ position: { x: 84, y: 8 } });
    const focused = diffRoot(page).locator('[contenteditable="true"]:focus');
    await expect
      .poll(async () => errors.at(0) ?? (await focused.count()))
      .toBe(1);
    await expect(state).toHaveAttribute("data-model", disk);
    await page.keyboard.type("#");
    await expect(state).toHaveAttribute("data-saved", /#/);
    const saved = await state.getAttribute("data-saved");
    if (!saved) throw new Error("Missing saved file");
    expect(saved.replace("#", "")).toBe(disk);
    const target = rewrite === "restored" ? 23 : lines.indexOf(clicked);
    expect(saved.split("\n")[target]).toContain("#");
    if (rewrite === "restored") {
      // The first save makes this a changed file again.
      await expect(focused).toHaveCount(1);
      await page.keyboard.type("!");
      await expect(state).toHaveAttribute(
        "data-saved",
        saved.replace("#", "#!"),
      );
      await expect(state).toHaveAttribute("data-attach-count", "1");
    }
    expect(errors).toEqual([]);
  });
}

for (const kind of ["expanded", "untracked"]) {
  test(`Use disk discards a draft in an ${kind} diff before the Git comparison changes`, async ({
    page,
  }) => {
    if (kind === "expanded") await openEditor(page);
    else {
      await page.goto(fixture("diff-edit-focus") + "?untracked");
      await expect(lineThirty(page)).toBeAttached();
      const point = await lineClickPoint(page);
      await page.mouse.click(point.x, point.y);
      await expect(diffRoot(page).locator("[data-caret]")).toBeAttached();
    }
    const state = testState(page);
    await page.locator("#rewrite").dispatchEvent("click");
    await page.keyboard.type("a");
    await expect(state).toHaveAttribute("data-status", "conflict");
    const disk = await state.getAttribute("data-saved");
    if (!disk?.startsWith("agent-")) throw new Error("Missing outside edit");
    await page.locator("#use-disk").click();
    await expect(state).toHaveAttribute("data-status", "clean");
    await expect(state).toHaveAttribute("data-model", disk);
    await expect(
      diffRoot(page).locator('[contenteditable="true"]'),
    ).toHaveCount(0);
    if (kind === "expanded") await reexpandAfterUseDisk(page);
    await lineThirty(page).click({ position: { x: 120, y: 8 } });
    await expect(diffRoot(page).locator("[data-caret]")).toBeAttached();
    const { character } = await lineCaret(page);
    const text = disk.split("\n")[29];
    expect(await lineThirty(page).textContent()).toBe(text);
    await page.keyboard.type("h");
    const edited = text.slice(0, character) + "h" + text.slice(character);
    const expected = disk.replace(text, edited);
    await expect(lineThirty(page)).toHaveText(edited);
    await expect(state).toHaveAttribute("data-model", expected);
    await expect(state).toHaveAttribute("data-saved", expected);
    await expect(state).toHaveAttribute("data-status", "clean");
  });
}

async function readInsertion(page: Page) {
  const row = diffRoot(page).locator(
    '[data-additions] [data-content] > [data-line="24"]',
  );
  await expect(row).toHaveText("const editedValue = 'new value';");
  const saved = await testState(page).getAttribute("data-saved");
  if (saved === null) throw new Error("Missing worktree contents");
  return {
    row,
    saved,
    reverted: saved.replace("const editedValue = 'new value';\n", ""),
  };
}

for (const conflict of [true, false]) {
  test(`recovery after a reverted insertion preserves the journal ${conflict ? "with" : "without"} a conflict`, async ({
    page,
  }) => {
    await page.goto(
      fixture("diff-edit-focus") +
        "?insertion&recover" +
        (conflict ? "&conflict" : ""),
    );
    const state = testState(page);
    await page.locator("#recover").click();
    await expect(state).toHaveAttribute("data-recovery-ready", "true");
    await page.reload();
    const root = diffRoot(page);
    const { row, saved, reverted } = await readInsertion(page);
    const draft = saved
      .replace("value30", "restored30")
      .replace("value50", "restored50");
    await page
      .locator("#rewrite")
      .evaluate((button: HTMLButtonElement, contents) => {
        button.dataset.contents = contents;
        button.click();
      }, reverted);
    await row.click({ position: { x: 1, y: 8 } });
    await expect(state).toHaveAttribute("data-status", "recovering");
    await page.evaluate(() => window.dispatchEvent(new Event("read-recovery")));
    await expect(state).toHaveAttribute("data-model", draft);
    if (conflict)
      await expect(state).toHaveAttribute("data-status", "conflict");
    await expect(state).toHaveAttribute("data-attach-count", "1");
    await root
      .locator('[data-content] > [data-line="24"]')
      .last()
      .click({ position: { x: 1, y: 8 } });
    await page.keyboard.type("q");
    const expected = draft.replace("const editedValue", "qconst editedValue");
    await expect(state).toHaveAttribute("data-model", expected);
    if (conflict) await expect(state).toHaveAttribute("data-saved", reverted);
    await expect(state).toHaveAttribute("data-recovery-status", "persisted");
    await page.evaluate(() =>
      window.dispatchEvent(new Event("inspect-journal")),
    );
    await expect(state).toHaveAttribute("data-journal", expected);
    await page.evaluate(() => window.dispatchEvent(new Event("release-write")));
    if (conflict) await page.locator("#keep-mine").click();
    await expect(state).toHaveAttribute("data-saved", expected);
    await expect(row).toHaveText(expected.split("\n")[23]);
    await expect(root.locator("[data-caret]")).toBeAttached();
  });
}

for (const [layout, name, change] of [
  [
    "split",
    "ten lines fewer",
    (text) => text.split("\n").slice(0, -10).join("\n"),
  ],
  [
    "unified",
    "ten lines more",
    (text) => text + "\nconst more = 1;".repeat(10),
  ],
  [
    "split",
    "three lines on top",
    (text) => "const top = 1;\n".repeat(3) + text,
  ],
  [
    "unified",
    "three lines on top",
    (text) => "const top = 1;\n".repeat(3) + text,
  ],
] satisfies [string, string, (text: string) => string][]) {
  test(`a recovered draft takes the next key in the ${layout} view when the file has ${name}`, async ({
    page,
  }) => {
    const errors: Error[] = [];
    page.on("pageerror", (error) => errors.push(error));
    await page.goto(
      fixture("diff-edit-focus") + `?insertion&recover&conflict&${layout}`,
    );
    const state = testState(page);
    await page.locator("#recover").click();
    await expect(state).toHaveAttribute("data-recovery-ready", "true");
    await page.reload();
    const root = diffRoot(page);
    const row = root.locator('[data-content] > [data-line="24"]').last();
    await expect(row).toHaveText("const editedValue = 'new value';");
    const saved = (await state.getAttribute("data-saved")) ?? "";
    const draft = saved
      .replace("value30", "restored30")
      .replace("value50", "restored50");
    const disk = change(saved);
    await page
      .locator("#rewrite")
      .evaluate((button: HTMLButtonElement, contents) => {
        button.dataset.contents = contents;
        button.click();
      }, disk);
    await row.click({ position: { x: 1, y: 8 } });
    await expect(state).toHaveAttribute("data-status", "recovering");
    await page.evaluate(() => window.dispatchEvent(new Event("read-recovery")));
    await expect(state).toHaveAttribute("data-status", "conflict");
    await expect(root.locator("[data-caret]")).toBeAttached();
    await page.keyboard.type("q");
    await expect(row).toHaveText("qconst editedValue = 'new value';");
    await page.evaluate(() =>
      window.dispatchEvent(new Event("refresh-comparison")),
    );
    await page.keyboard.type("w");
    await expect(row).toHaveText("qwconst editedValue = 'new value';");
    await expect(state).toHaveAttribute(
      "data-model",
      draft.replace("const editedValue", "qwconst editedValue"),
    );
    await expect(state).toHaveAttribute("data-attach-count", "1");

    await page.evaluate(() => window.dispatchEvent(new Event("release-write")));
    await page.locator("#use-disk").click();
    await expect(state).toHaveAttribute("data-status", "clean");
    const lines = disk.split("\n");
    await expect(row).toHaveText(lines[23]);
    await row.click({ position: { x: 1, y: 8 } });
    await expect(root.locator("[data-caret]")).toBeAttached();
    await page.keyboard.type("h");
    lines[23] = "h" + lines[23];
    await expect(row).toHaveText(lines[23]);
    await expect(state).toHaveAttribute("data-saved", lines.join("\n"));
    expect(errors).toEqual([]);
  });
}

test("an empty file in conflict shows the draft, and another tile leads to it", async ({
  page,
}) => {
  const url = fixture("diff-edit-focus") + "?untracked&recover&cache";
  await page.goto(url);
  const state = testState(page);
  await page.locator("#recover").click();
  await expect(state).toHaveAttribute("data-recovery-ready", "true");
  await page.goto(url + "&empty");
  const hint = page.getByTestId("empty-origin-edit-affordance");
  await hint.press("Enter");
  await page.evaluate(() => window.dispatchEvent(new Event("read-recovery")));
  await expect(state).toHaveAttribute("data-status", "conflict");
  await expect(hint).toHaveCount(0);
  await expect(
    diffRoot(page).locator('[data-content] > [data-line="30"]'),
  ).toHaveText("const restored30 = 30;");

  await page.locator("#peer-open").click();
  await hint.press("Enter");
  await expect(diffRoot(page).locator("[contenteditable=true]")).toBeFocused();
  await page.keyboard.type("q");
  await expect(state).toHaveAttribute("data-model", /q/);
  await page.locator("#use-disk").click();
  await expect(state).toHaveAttribute("data-model", "");
  await hint.first().press("Enter");
  await expect(diffRoot(page).locator("[contenteditable=true]")).toHaveCount(1);
});

test("reopening an unedited comparison sends no diff to the worker", async ({
  page,
}) => {
  await page.addInitScript(() => {
    window.Worker = class extends Worker {
      constructor(...args: ConstructorParameters<typeof Worker>) {
        super(...args);
        this.postMessage = new Proxy(this.postMessage.bind(this), {
          apply(send, worker: Worker, values: [message: { type: string }]) {
            if (values[0].type === "diff") {
              const data = document.documentElement.dataset;
              data.diffRequests = String(Number(data.diffRequests ?? 0) + 1);
            }
            Reflect.apply(send, worker, values);
          },
        });
      }
    };
  });
  await page.goto(fixture("diff-edit-focus") + "?cache");
  const colored = diffRoot(page)
    .locator('[data-additions] [data-line="24"] span[style]')
    .first();
  await expect(colored).toBeAttached();
  const root = await diffRoot(page).elementHandle();
  const requests = () =>
    page.locator("html").getAttribute("data-diff-requests");
  const first = await requests();
  expect(Number(first)).toBeGreaterThan(0);
  await page.locator("#reopen").click();
  await expect.poll(() => root.evaluate((el) => el.isConnected)).toBe(false);
  await expect(colored).toBeAttached();
  expect(await requests()).toBe(first);

  await expandTrailingContext(page);
  await expect(lineThirty(page).locator("span[style]").first()).toBeAttached();
  const expanded = await requests();
  const point = await lineClickPoint(page);
  await page.mouse.click(point.x, point.y);
  await expect(diffRoot(page).locator("[data-caret]")).toBeAttached();
  expect(await requests()).toBe(expanded);
});

test("a second tile reads the comparison without the first tile's edits", async ({
  page,
}) => {
  await page.goto(fixture("diff-edit-focus") + "?cache");
  await expandTrailingContext(page);
  const point = await lineClickPoint(page);
  await page.mouse.click(point.x, point.y);
  await expect(diffRoot(page).locator("[data-caret]")).toBeAttached();
  await page.locator("#rewrite").dispatchEvent("click");
  await page.keyboard.type("abc");
  await expect(testState(page)).toHaveAttribute("data-status", "conflict");
  await page.locator("#peer-open").click();
  const peer = page.locator("#peer diffs-container");
  await peer.locator(TRAILING_EXPANDER).first().click();
  await expect(peer.locator(LINE_30)).toHaveText("const outside30 = 30;");
  await expect(lineThirty(page)).toContainText("abc");
});

test("Use disk from a second tile retires the editor holding the discarded draft", async ({
  page,
}) => {
  await page.goto(fixture("diff-edit-focus") + "?cache");
  await expandTrailingContext(page);
  const point = await lineClickPoint(page);
  await page.mouse.click(point.x, point.y);
  await expect(diffRoot(page).locator("[data-caret]")).toBeAttached();
  await page.locator("#peer-open").click();
  await page
    .locator('#peer [data-additions] [data-content] > [data-line="24"]')
    .click();
  await lineThirty(page).click();
  await page.locator("#rewrite").dispatchEvent("click");
  await page.keyboard.type("abc");
  const state = testState(page);
  await expect(state).toHaveAttribute("data-status", "conflict");
  const disk = await state.getAttribute("data-saved");
  if (!disk?.startsWith("agent-")) throw new Error("Missing outside text");
  await page
    .locator("#second")
    .getByRole("button", { name: "Conflict" })
    .click();
  const useDisk = page
    .getByRole("dialog")
    .getByRole("button", { name: "Use disk", exact: true });
  await expect(useDisk).toBeVisible();
  // Start a shared file read without an outside pointer press dismissing the menu.
  const peer = page.locator("#peer diffs-container");
  await peer.locator(TRAILING_EXPANDER).first().dispatchEvent("click");
  await expect(peer.locator(LINE_30)).toHaveText("const outside30 = 30;");
  await useDisk.click();
  expect(await state.getAttribute("data-attach-count")).toBe("1");
  await expect(state).toHaveAttribute("data-status", "clean");
  await expect(diffRoot(page).locator('[contenteditable="true"]')).toHaveCount(
    0,
  );
  await expect(state).toHaveAttribute("data-model", disk);
  await page.locator("#rewrite").dispatchEvent("click");
  const newest = "agent-" + disk.replace("outside30", "newer30");
  await expect(state).toHaveAttribute("data-saved", newest);
  await reexpandAfterUseDisk(page);
  await expect(lineThirty(page)).toHaveText("const newer30 = 30;");
  await lineThirty(page).click({ position: { x: 1, y: 8 } });
  await expect(diffRoot(page).locator("[data-caret]")).toBeAttached();
  await expect(lineThirty(page)).toHaveText("const newer30 = 30;");
  await expect(state).toHaveAttribute("data-model", newest);
  await page.keyboard.type("h");
  const expected = newest.replace("const newer30", "hconst newer30");
  await expect(lineThirty(page)).toHaveText("hconst newer30 = 30;");
  await expect(state).toHaveAttribute("data-model", expected);
  await expect(state).toHaveAttribute("data-saved", expected);
});

test("Keep mine keeps a recovered draft on the next key", async ({ page }) => {
  await page.goto(fixture("diff-edit-focus") + "?recover");
  const state = testState(page);
  await page.locator("#recover").click();
  await expect(state).toHaveAttribute("data-recovery-ready", "true");
  await expandTrailingContext(page);
  const point = await lineClickPoint(page);
  await page.mouse.click(point.x, point.y);

  await expect(state).toHaveAttribute("data-status", "recovering");
  await page.evaluate(() => window.dispatchEvent(new Event("read-recovery")));
  await expect(state).toHaveAttribute("data-status", "conflict");
  const recovered = await state.getAttribute("data-model");
  if (!recovered?.includes("restored30") || !recovered.includes("restored50"))
    throw new Error("Missing recovery");
  await expect(page.getByRole("button", { name: "Conflict" })).toBeVisible();
  await expect(diffRoot(page).locator("[data-caret]")).toBeAttached();
  const { lineText, character: typedAt } = await lineCaret(page);
  expect(lineText).toBe(recovered.split("\n")[29]);
  await page.keyboard.type("q");
  const draft = recovered.replace(
    lineText,
    lineText.slice(0, typedAt) + "q" + lineText.slice(typedAt),
  );
  await expect(state).toHaveAttribute("data-model", draft);
  await page.locator("#keep-mine").click();
  await expect(state).toHaveAttribute("data-saved", draft);
  const restored = draft.split("\n")[29];
  await expect(lineThirty(page)).toHaveText(restored);
  await expect(
    diffRoot(page).locator(
      '[data-additions] [data-content] > [data-line="50"]',
    ),
  ).toHaveText(draft.split("\n")[49]);
  const current = await lineClickPoint(page);
  await page.mouse.click(current.x, current.y);
  await expect(diffRoot(page).locator("[data-caret]")).toBeAttached();
  const { character } = await lineCaret(page);
  await page.keyboard.type("h");
  const edited = restored.slice(0, character) + "h" + restored.slice(character);
  const expected = draft.replace(restored, edited);
  await expect(state).toHaveAttribute("data-model", expected);
  await expect(state).toHaveAttribute("data-saved", expected);
  await expect(lineThirty(page)).toHaveText(edited);
});

test("Keep mine leaves an initially empty Git file editable", async ({
  page,
}) => {
  const errors: Error[] = [];
  page.on("pageerror", (error) => errors.push(error));
  await page.goto(fixture("diff-edit-focus") + "?untracked&empty");
  const state = testState(page);
  await page.getByTestId("empty-origin-edit-affordance").press("Enter");
  await expect(diffRoot(page).locator("[data-caret]")).toBeAttached();
  await page.locator("#rewrite").dispatchEvent("click");
  await page.keyboard.type("abcdef");
  await expect(state).toHaveAttribute("data-status", "conflict");
  await expect(state).toHaveAttribute("data-saved", "agent-");
  await page.locator("#keep-mine").dispatchEvent("click");
  await expect(state).toHaveAttribute("data-saved", "abcdef");
  await page.keyboard.type("z");
  await expect(state).toHaveAttribute("data-saved", "abcdefz");
  await expect(state).toHaveAttribute("data-model", "abcdefz");
  await expect(
    diffRoot(page).locator('[data-content] > [data-line="1"]'),
  ).toHaveText("abcdefz");
  await expect(state).toHaveAttribute("data-attach-count", "1");
  expect(errors).toEqual([]);
});
