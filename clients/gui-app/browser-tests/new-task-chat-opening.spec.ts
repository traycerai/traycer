import { expect, test, type Page } from "@playwright/test";

import { fixture, nextFrames } from "./support/fixtures.ts";

/**
 * A new task's first message is drawn in its chat tile from the first frame,
 * from the handoff Send saved, and the chat's first snapshot swaps nothing
 * under the person's eyes: one bubble, one message box, no wait text, no
 * movement, and the caret stays in the box.
 */

test.use({
  colorScheme: "light",
  deviceScaleFactor: 1,
  viewport: { width: 1280, height: 800 },
});

const RECT_EPSILON_PX = 1;
const FOLLOW_UP = "Then list open PRs";

type Rect = readonly [number, number, number, number];

interface FrameSample {
  readonly bubbles: number;
  readonly boxes: number;
  readonly bubble: Rect;
  readonly box: Rect;
  readonly preContent: boolean;
  readonly waitText: boolean;
  readonly focusInBox: boolean;
  readonly sameBox: boolean;
  readonly editorText: string;
}

/** Samples the page on every animation frame from the document's start. */
async function recordFrames(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const frames: FrameSample[] = [];
    let firstBox: Element | null = null;
    Reflect.set(window, "__openingFrames", frames);
    const rectOf = (element: Element | null): Rect => {
      if (element === null) return [0, 0, 0, 0];
      const { x, y, width, height } = element.getBoundingClientRect();
      return [x, y, width, height];
    };
    // What the person sees: a list holds a row it has not laid out yet at
    // opacity 0, so a bubble counts only once it and every ancestor paint.
    const painted = (element: Element): boolean => {
      for (
        let node: Element | null = element;
        node;
        node = node.parentElement
      ) {
        const style = getComputedStyle(node);
        if (style.opacity === "0" || style.visibility === "hidden")
          return false;
      }
      return true;
    };
    const tick = (): void => {
      const bubbles = Array.from(
        document.querySelectorAll("[data-user-message-display]"),
      ).filter(painted);
      const boxes = document.querySelectorAll("[data-chat-composer]");
      if (firstBox === null && boxes.length > 0) firstBox = boxes.item(0);
      frames.push({
        sameBox: boxes.length === 1 && boxes.item(0) === firstBox,
        editorText:
          document.querySelector("[data-composer-editor]")?.textContent ?? "",
        bubbles: bubbles.length,
        boxes: boxes.length,
        bubble: rectOf(bubbles[0] ?? null),
        box: rectOf(boxes.item(0)),
        preContent:
          document.querySelector('[data-testid^="chat-tile-pre-content"]') !==
          null,
        waitText: /Waiting for|Loading/.test(document.body.textContent),
        focusInBox: Array.from(boxes).some((boxElement) =>
          boxElement.contains(document.activeElement),
        ),
      });
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });
}

async function framesOf(page: Page): Promise<ReadonlyArray<FrameSample>> {
  return page.evaluate(
    () => Reflect.get(window, "__openingFrames") as FrameSample[],
  );
}

const OPENING_QUERY = "order=chat-first&start=send&handoff=1";

async function openChat(page: Page, query: string): Promise<void> {
  await page.goto(`${fixture("courier-first-send")}?${query}`);
  await expect(page.locator("[data-chat-composer]")).toBeVisible();
}

async function openUntilStreamConnected(page: Page): Promise<void> {
  await openChat(page, OPENING_QUERY);
  await page.waitForFunction("window.__firstSendProbe.streamConnected()");
}

/**
 * The frames from the first one the chat is drawn in, box and bubble, which
 * must hold still to the end. The transcript's list holds its rows unpainted
 * for its first layout, so the box can be a few frames ahead of the bubble
 * when the tile first appears; from then on neither may go.
 */
function framesFromFirstDrawn(
  all: ReadonlyArray<FrameSample>,
): ReadonlyArray<FrameSample> {
  const first = all.findIndex((frame) => frame.boxes > 0 && frame.bubbles > 0);
  expect(first).toBeGreaterThanOrEqual(0);
  const frames = all.slice(first);
  expect(frames.length).toBeGreaterThan(10);
  return frames;
}

function expectHeldStill(frames: ReadonlyArray<FrameSample>): void {
  for (const frame of frames) {
    expect(frame.bubbles).toBe(1);
    expect(frame.boxes).toBe(1);
    expect(frame.preContent).toBe(false);
    expect(frame.waitText).toBe(false);
  }
  const settled = frames[frames.length - 1];
  for (const frame of frames) {
    expect(drift(frame.bubble, settled.bubble)).toBeLessThanOrEqual(
      RECT_EPSILON_PX,
    );
    expect(drift(frame.box, settled.box)).toBeLessThanOrEqual(RECT_EPSILON_PX);
  }
}

function drift(a: Rect, b: Rect): number {
  return Math.max(...a.map((value, index) => Math.abs(value - b[index])));
}

test("the opening message and the box hold still from the first frame through the first snapshot", async ({
  page,
}) => {
  await recordFrames(page);
  await openUntilStreamConnected(page);
  const box = page.locator("[data-chat-composer] [contenteditable=true]");
  await box.focus();
  await nextFrames(page, 5);
  await page.evaluate("window.__firstSendProbe.deliverFirstSnapshot()");
  await nextFrames(page, 10);

  const frames = framesFromFirstDrawn(await framesOf(page));
  expectHeldStill(frames);
  // The box was focused before the snapshot, and the snapshot never took it.
  const focused = frames.findIndex((frame) => frame.focusInBox);
  expect(focused).toBeGreaterThanOrEqual(0);
  expect(frames.slice(focused).every((frame) => frame.focusInBox)).toBe(true);
});

test("a message typed before the snapshot is drawn as a second row and clears the box", async ({
  page,
}) => {
  await openUntilStreamConnected(page);
  const box = page.locator("[data-chat-composer] [contenteditable=true]");
  await box.click();
  await page.keyboard.type(FOLLOW_UP);
  await page.keyboard.press("Enter");

  await expect(page.locator("[data-user-message-display]")).toHaveCount(2);
  await expect(
    page.locator("[data-user-message-display]").nth(1),
  ).toContainText(FOLLOW_UP);
  await expect(box).toHaveText("");
});

test("the box keeps its node, text and caret when the task's session arrives after the chat is drawn", async ({
  page,
}) => {
  await recordFrames(page);
  await openChat(page, `${OPENING_QUERY}&surface=1`);
  const box = page.locator("[data-chat-composer] [contenteditable=true]");
  await box.click();
  await page.keyboard.type("abc");
  await nextFrames(page, 5);
  const framesBeforeHandle = (await framesOf(page)).length;
  await page.evaluate("window.__firstSendProbe.deliverEpicHandle()");
  await nextFrames(page, 5);
  await page.waitForFunction("window.__firstSendProbe.streamConnected()");
  await page.evaluate("window.__firstSendProbe.deliverFirstSnapshot()");
  await nextFrames(page, 10);

  const all = await framesOf(page);
  const frames = framesFromFirstDrawn(all);
  // Drawn before the handle, and held through it and the snapshot.
  expect(all.length - frames.length).toBeLessThan(framesBeforeHandle);
  expectHeldStill(frames);
  for (const frame of frames) expect(frame.sameBox).toBe(true);
  // From the frame the typing landed in, through the handle and the snapshot.
  const typed = frames.findIndex((frame) => frame.editorText === "abc");
  expect(typed).toBeGreaterThanOrEqual(0);
  for (const frame of frames.slice(typed)) {
    expect(frame.editorText).toBe("abc");
    expect(frame.focusInBox).toBe(true);
  }
  const caretAtEnd = await box.evaluate((editor) => {
    const selection = window.getSelection();
    if (selection === null || selection.rangeCount === 0) return false;
    const range = selection.getRangeAt(0);
    const tail = document.createRange();
    tail.setStart(range.endContainer, range.endOffset);
    tail.setEnd(editor, editor.childNodes.length);
    return range.collapsed && tail.toString() === "";
  });
  expect(caretAtEnd).toBe(true);
});
