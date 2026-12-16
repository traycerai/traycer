import { expect, test, type Page } from "@playwright/test";

import {
  centreOf,
  fixture,
  nextFrames,
  recordTileCrashes,
} from "./support/fixtures.ts";

/**
 * A new task's first message is drawn in its chat tile from the press, from
 * the handoff Send saved, and nothing that follows swaps anything under the
 * person's eyes: the create's acknowledgement, the task's session, the chat's
 * own session and its first snapshot. One bubble, one message box, the view
 * eye, the minimap's rail mark and its active mark, and the working line in
 * every frame, none of them moving, no wait text, and the caret stays in the
 * box.
 */

test.use({
  colorScheme: "light",
  deviceScaleFactor: 1,
  viewport: { width: 1280, height: 800 },
});

let tileCrashes: readonly string[] = [];
test.beforeEach(({ page }) => {
  tileCrashes = recordTileCrashes(page);
});
test.afterEach(() => {
  expect(tileCrashes, "a tile crashed").toEqual([]);
});

const RECT_EPSILON_PX = 1;
const FOLLOW_UP = "Then list open PRs";

type Rect = readonly [number, number, number, number];

interface Painted {
  readonly count: number;
  readonly rect: Rect;
}

interface FrameSample {
  readonly bubble: Painted;
  readonly box: Painted;
  readonly eye: Painted;
  /** aria-pressed of the painted Detailed view toggle, null when none paints. */
  readonly detailedPressed: string | null;
  readonly railMark: Painted;
  readonly activeMark: Painted;
  /** The rail marks the last turn, the one a list at its end shows. */
  readonly activeOnLastTurn: boolean;
  readonly workingLine: Painted;
  readonly preContent: boolean;
  readonly waitText: boolean;
  readonly focusInBox: boolean;
  readonly sameBox: boolean;
  readonly editorText: string;
}

/**
 * Samples the page in every frame from the document's start, as it is
 * painted: after the frame's resize observers have run, which can still move
 * what an animation frame callback sees. An observer created in the frame
 * is the last to run in it.
 */
async function recordFrames(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const frames: FrameSample[] = [];
    let firstBox: Element | null = null;
    Reflect.set(window, "__openingFrames", frames);
    // What the person sees: a list holds a row it has not laid out yet at
    // opacity 0, so an element counts only once it and every ancestor paint.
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
      const { width, height } = element.getBoundingClientRect();
      return width > 0 && height > 0;
    };
    const sample = (selector: string): Painted => {
      const shown = Array.from(document.querySelectorAll(selector)).filter(
        painted,
      );
      const first = shown.at(0);
      if (first === undefined) return { count: 0, rect: [0, 0, 0, 0] };
      const { x, y, width, height } = first.getBoundingClientRect();
      return { count: shown.length, rect: [x, y, width, height] };
    };
    const record = (): void => {
      const boxes = document.querySelectorAll("[data-chat-composer]");
      if (firstBox === null && boxes.length > 0) firstBox = boxes.item(0);
      frames.push({
        bubble: sample("[data-user-message-display]"),
        box: sample("[data-chat-composer]"),
        eye: sample('[data-testid="courier-floating-eye"]'),
        detailedPressed:
          Array.from(
            document.querySelectorAll(
              '[data-testid="courier-detailed-view-toggle"]',
            ),
          )
            .filter(painted)
            .at(0)
            ?.getAttribute("aria-pressed") ?? null,
        railMark: sample('[data-testid="chat-turn-minimap-tick"]'),
        activeMark: sample(
          '[data-testid="chat-turn-minimap-tick"][data-active="true"]',
        ),
        activeOnLastTurn:
          Array.from(
            document.querySelectorAll('[data-testid="chat-turn-minimap-tick"]'),
          )
            .filter(painted)
            .at(-1)
            ?.getAttribute("data-active") === "true",
        workingLine: sample('[data-testid="courier-working-status"]'),
        sameBox: boxes.length === 1 && boxes.item(0) === firstBox,
        editorText:
          document.querySelector("[data-composer-editor]")?.textContent ?? "",
        preContent:
          document.querySelector('[data-testid^="chat-tile-pre-content"]') !==
          null,
        waitText: /Waiting for|Loading/.test(document.body.textContent),
        focusInBox: Array.from(boxes).some((boxElement) =>
          boxElement.contains(document.activeElement),
        ),
      });
    };
    const tick = (): void => {
      const observer = new ResizeObserver(() => {
        observer.disconnect();
        record();
      });
      observer.observe(document.documentElement);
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

/** Drawn by the surface host from the press, before the create is answered. */
const PRESS_QUERY = "order=chat-first&start=send&handoff=1&surface=1";

async function openAtPress(page: Page, extra: string): Promise<void> {
  await page.goto(`${fixture("courier-first-send")}?${PRESS_QUERY}${extra}`);
  await expect(page.locator("[data-chat-composer]")).toBeVisible();
}

/** The create's acknowledgement, then the task's session and the chat's. */
async function openTask(page: Page): Promise<void> {
  await page.evaluate("window.__firstSendProbe.acknowledgeCreate()");
  await nextFrames(page, 5);
  await page.evaluate("window.__firstSendProbe.deliverEpicHandle()");
  await page.waitForFunction("window.__firstSendProbe.streamConnected()");
  await nextFrames(page, 5);
}

/** From the first frame the record draws anything in. */
function framesFromRecord(
  all: ReadonlyArray<FrameSample>,
): ReadonlyArray<FrameSample> {
  const first = all.findIndex(
    (frame) =>
      frame.box.count > 0 ||
      frame.bubble.count > 0 ||
      frame.eye.count > 0 ||
      frame.railMark.count > 0 ||
      frame.workingLine.count > 0,
  );
  expect(first).toBeGreaterThanOrEqual(0);
  const frames = all.slice(first);
  expect(frames.length).toBeGreaterThan(10);
  return frames;
}

type HeldPart = keyof Pick<
  FrameSample,
  "bubble" | "box" | "eye" | "railMark" | "activeMark" | "workingLine"
>;

const HELD: ReadonlyArray<HeldPart> = [
  "bubble",
  "box",
  "eye",
  "railMark",
  "activeMark",
  "workingLine",
];

/**
 * Where a part stands. The working line is held by its place: its width is
 * its words', which settle in its first frames.
 */
function placeOf(part: HeldPart, rect: Rect): Rect {
  return part === "workingLine" ? [rect[0], rect[1], 0, rect[3]] : rect;
}

function expectHeldStill(frames: ReadonlyArray<FrameSample>): void {
  const settled = frames[frames.length - 1];
  frames.forEach((frame, index) => {
    for (const part of HELD) {
      expect(frame[part].count, `${part} in frame ${String(index)}`).toBe(1);
      expect(
        drift(
          placeOf(part, frame[part].rect),
          placeOf(part, settled[part].rect),
        ),
        `${part} moved in frame ${String(index)}`,
      ).toBeLessThanOrEqual(RECT_EPSILON_PX);
    }
    expect(frame.preContent).toBe(false);
    expect(frame.waitText).toBe(false);
  });
}

function drift(a: Rect, b: Rect): number {
  return Math.max(...a.map((value, index) => Math.abs(value - b[index])));
}

test("the opening holds still from the press through the first snapshot", async ({
  page,
}) => {
  await recordFrames(page);
  await openAtPress(page, "");
  const box = page.locator("[data-chat-composer] [contenteditable=true]");
  await box.focus();
  await nextFrames(page, 5);
  await openTask(page);
  await page.evaluate("window.__firstSendProbe.deliverFirstSnapshot()");
  await nextFrames(page, 10);

  const frames = framesFromRecord(await framesOf(page));
  expectHeldStill(frames);
  for (const frame of frames) expect(frame.sameBox).toBe(true);
  // The box was focused at the press, and nothing after took it.
  const focused = frames.findIndex((frame) => frame.focusInBox);
  expect(focused).toBeGreaterThanOrEqual(0);
  expect(frames.slice(focused).every((frame) => frame.focusInBox)).toBe(true);
});

test("a message typed before the task opens is drawn as a second row and clears the box", async ({
  page,
}) => {
  await openAtPress(page, "");
  const box = page.locator("[data-chat-composer] [contenteditable=true]");
  await box.click();
  await page.keyboard.type(FOLLOW_UP);
  await page.keyboard.press("Enter");

  const bubbles = page.locator("[data-user-message-display]");
  await expect(bubbles).toHaveCount(2);
  await expect(bubbles.nth(1)).toContainText(FOLLOW_UP);
  await expect(box).toHaveText("");
  // The live chat draws the same two rows.
  await openTask(page);
  await expect(bubbles).toHaveCount(2);
  await expect(bubbles.nth(1)).toContainText(FOLLOW_UP);
});

test("the box keeps its node, text and caret when the task's session arrives after the chat is drawn", async ({
  page,
}) => {
  await recordFrames(page);
  await openAtPress(page, "");
  const box = page.locator("[data-chat-composer] [contenteditable=true]");
  await box.click();
  await page.keyboard.type("abc");
  // Mid-text, where a box rebuilt with the same text would not put it.
  await page.keyboard.press("ArrowLeft");
  await nextFrames(page, 5);
  await openTask(page);
  await page.evaluate("window.__firstSendProbe.deliverFirstSnapshot()");
  await nextFrames(page, 10);

  const frames = framesFromRecord(await framesOf(page));
  expectHeldStill(frames);
  for (const frame of frames) expect(frame.sameBox).toBe(true);
  // From the frame the typing landed in, through the handle and the snapshot.
  const typed = frames.findIndex((frame) => frame.editorText === "abc");
  expect(typed).toBeGreaterThanOrEqual(0);
  for (const frame of frames.slice(typed)) {
    expect(frame.editorText).toBe("abc");
    expect(frame.focusInBox).toBe(true);
  }
  const caret = await box.evaluate((editor) => {
    const selection = window.getSelection();
    if (selection === null || selection.rangeCount === 0) return null;
    const range = selection.getRangeAt(0);
    const before = document.createRange();
    before.setStart(editor, 0);
    before.setEnd(range.endContainer, range.endOffset);
    return { collapsed: range.collapsed, offset: before.toString().length };
  });
  expect(caret).toEqual({ collapsed: true, offset: 2 });
});

test("a long first message in a short pane holds still from the press through the first snapshot", async ({
  page,
}) => {
  await page.setViewportSize({ width: 820, height: 420 });
  await recordFrames(page);
  await openAtPress(page, "&prompt=long");
  await nextFrames(page, 5);
  await openTask(page);
  await page.evaluate("window.__firstSendProbe.deliverFirstSnapshot()");
  await nextFrames(page, 10);

  expectHeldStill(framesFromRecord(await framesOf(page)));
});

test("a chat Send started in Detailed view is drawn in it from the press through the first snapshot", async ({
  page,
}) => {
  await recordFrames(page);
  await openAtPress(page, "&view=detailed");
  await expect(
    page.locator('[data-testid="courier-detailed-view-toggle"]'),
  ).toHaveAttribute("aria-pressed", "true");
  await nextFrames(page, 5);
  await openTask(page);
  await page.evaluate("window.__firstSendProbe.deliverFirstSnapshot()");
  await nextFrames(page, 10);

  const frames = framesFromRecord(await framesOf(page));
  expectHeldStill(frames);
  // Detailed from the first drawn frame, not Focused for a few and back.
  frames.forEach((frame, index) => {
    expect(
      frame.detailedPressed,
      `Detailed view in frame ${String(index)}`,
    ).toBe("true");
  });
  await expect(
    page.locator('[data-testid="courier-detailed-view-toggle"]'),
  ).toHaveAttribute("aria-pressed", "true");
});

test("a chat first drawn with the task's session already there holds still through its own session and snapshot", async ({
  page,
}) => {
  await recordFrames(page);
  await openAtPress(page, "&handle=early");
  await nextFrames(page, 5);
  await page.evaluate("window.__firstSendProbe.acknowledgeCreate()");
  await page.waitForFunction("window.__firstSendProbe.streamConnected()");
  await nextFrames(page, 5);
  await page.evaluate("window.__firstSendProbe.deliverFirstSnapshot()");
  await nextFrames(page, 10);

  expectHeldStill(framesFromRecord(await framesOf(page)));
});

test("a message queued before the task opens keeps the rail's active mark on its turn as the chat takes over", async ({
  page,
}) => {
  await recordFrames(page);
  await openAtPress(page, "");
  const box = page.locator("[data-chat-composer] [contenteditable=true]");
  await box.click();
  await page.keyboard.type(FOLLOW_UP);
  await page.keyboard.press("Enter");
  await expect(page.locator("[data-user-message-display]")).toHaveCount(2);
  await nextFrames(page, 5);
  await openTask(page);
  await page.evaluate("window.__firstSendProbe.deliverFirstSnapshot()");
  await nextFrames(page, 10);

  const all = await framesOf(page);
  const queued = all.findIndex((frame) => frame.bubble.count === 2);
  expect(queued).toBeGreaterThanOrEqual(0);
  const frames = all.slice(queued);
  const settled = frames[frames.length - 1];
  frames.forEach((frame, index) => {
    expect(frame.bubble.count, `bubbles in frame ${String(index)}`).toBe(2);
    expect(
      frame.activeMark.count,
      `active mark in frame ${String(index)}`,
    ).toBe(1);
    expect(
      frame.activeOnLastTurn,
      `active mark off the last turn in frame ${String(index)}`,
    ).toBe(true);
    expect(
      drift(frame.activeMark.rect, settled.activeMark.rect),
      `active mark moved in frame ${String(index)}`,
    ).toBeLessThanOrEqual(RECT_EPSILON_PX);
  });
});

/**
 * The Start Page fixture, with the create, the tab's ownership claim, the
 * task's snapshot and the chat's own snapshot each delivered by the spec
 * (`window.__newTaskRealScreen`, `window.__newTaskChat`, declared by the
 * other new-task specs).
 */
const FIRST_MESSAGE = "Inspect the project";
const BUBBLE = "[data-user-message-display]";

const SKELETON =
  ':is([data-testid="tile-canvas"], [data-testid="epic-sidebar-column"]) :is([aria-busy="true"], [data-slot="skeleton"])';

/** The chat, its one message, its box and the sidebar, painted, no skeleton. */
async function expectChatHeld(page: Page): Promise<void> {
  const bubbles = page.locator(BUBBLE);
  for (const part of [
    bubbles,
    page.locator("[data-chat-composer]"),
    page.getByTestId("epic-sidebar-column"),
  ])
    await expect(part).toBeVisible();
  await expect(bubbles).toHaveCount(1);
  await expect(bubbles).toContainText(FIRST_MESSAGE);
  await expect(page.locator(SKELETON)).toHaveCount(0);
}

/** Sends the first message and waits for the create to reach the host. */
async function sendFirst(page: Page, query: string): Promise<void> {
  await page.goto(`${fixture("new-draft-shortcut")}?${query}`);
  const editor = page.locator(
    '[data-visible="true"] [data-testid="composer-editor"]',
  );
  await expect(editor).toBeVisible();
  await editor.click();
  await page.keyboard.type(FIRST_MESSAGE);
  await page.keyboard.press("Enter");
  await expect
    .poll(() => page.evaluate(() => window.__newTaskRealScreen?.created()))
    .not.toBeNull();
}

/** Answers the create and grants the tab's claim. */
async function answerAndGrant(page: Page): Promise<void> {
  const task = await page.evaluate(() =>
    window.__newTaskRealScreen?.reserved(),
  );
  if (task === null || task === undefined)
    throw new Error("expected the Send's reservation");
  await page.evaluate(() => window.__newTaskRealScreen?.acknowledge());
  await expect
    .poll(() =>
      page.evaluate(
        (ids) =>
          window.__newTaskRealScreen?.claimsFor(ids.tabId, ids.epicId) ?? -1,
        task,
      ),
    )
    .toBe(1);
  await page.evaluate(() => window.__newTaskRealScreen?.grantOwnership());
  await expect
    .poll(() => chatTransport(page))
    .toContain("stream:chat.subscribe");
}

/** Sends the first message, answers the create and grants the tab's claim. */
async function sendAndGrant(page: Page, query: string): Promise<void> {
  await sendFirst(page, query);
  await answerAndGrant(page);
}

function chatTransport(page: Page): Promise<readonly string[]> {
  return page.evaluate(() => window.__newTaskChat?.transport() ?? []);
}

async function sentMessages(page: Page): Promise<readonly string[]> {
  return (await chatTransport(page)).filter((line) =>
    line.startsWith("chat.send "),
  );
}

test("a message typed once the chat is open, before the task's snapshot, stays visible behind the first and goes out once after it", async ({
  page,
}) => {
  await sendAndGrant(page, "ack=held&pending=1");
  await page.evaluate(() => window.__newTaskChat?.deliverChatSnapshot());
  const box = page
    .locator("[data-chat-composer] [contenteditable=true]")
    .filter({ visible: true });
  await box.click();
  await page.keyboard.type(FOLLOW_UP);
  await page.keyboard.press("Enter");

  const bubbles = page.locator(BUBBLE);
  const working = page.getByTestId("courier-working-status");
  const expectBothShown = async (): Promise<void> => {
    await expect(bubbles).toHaveCount(2);
    await expect(bubbles.nth(0)).toContainText(FIRST_MESSAGE);
    await expect(bubbles.nth(1)).toContainText(FOLLOW_UP);
    await expect(working).toBeVisible();
  };
  await expectBothShown();
  await nextFrames(page, 10);
  await expectBothShown();
  // The follow-up is not sent on its own, ahead of the first message.
  expect(await sentMessages(page)).not.toContain(`chat.send ${FOLLOW_UP}`);

  await page.evaluate(() => window.__newTaskRealScreen?.deliverSnapshot());
  await expect
    .poll(() => sentMessages(page))
    .toEqual([`chat.send ${FIRST_MESSAGE}`, `chat.send ${FOLLOW_UP}`]);
  await nextFrames(page, 10);
  await expectBothShown();
  expect(await sentMessages(page)).toEqual([
    `chat.send ${FIRST_MESSAGE}`,
    `chat.send ${FOLLOW_UP}`,
  ]);
});

test("a chat that opens with the first message already in it keeps the chat, message, box and sidebar through a late task snapshot, with no skeleton", async ({
  page,
}) => {
  await sendAndGrant(page, "ack=held&pending=1&started=1");
  await page.evaluate(() => window.__newTaskChat?.deliverChatSnapshot());

  await expectChatHeld(page);
  for (let step = 0; step < 5; step += 1) {
    await nextFrames(page, 5);
    await expectChatHeld(page);
  }

  // The task's snapshot arrives late: from its delivery, each of ten frames
  // shows the very nodes found now, painted, and no skeleton.
  const problems = await page.evaluate(async () => {
    const selectors = {
      bubble: "[data-user-message-display]",
      composer: "[data-chat-composer]",
      sidebar: '[data-testid="epic-sidebar-column"]',
    };
    const skeleton =
      ':is([data-testid="tile-canvas"], [data-testid="epic-sidebar-column"]) :is([aria-busy="true"], [data-slot="skeleton"])';
    const originals = Object.entries(selectors).map(
      ([name, selector]) =>
        [name, selector, document.querySelector(selector)] as const,
    );
    const found: string[] = [];
    window.__newTaskRealScreen?.deliverSnapshot();
    for (let frame = 1; frame <= 10; frame += 1) {
      await new Promise((resolve) => requestAnimationFrame(resolve));
      for (const [name, selector, original] of originals) {
        const node = document.querySelector(selector);
        if (original === null || node !== original)
          found.push(`${name} replaced in frame ${String(frame)}`);
        else if (
          !node.checkVisibility({
            checkOpacity: true,
            checkVisibilityCSS: true,
          })
        )
          found.push(`${name} not painted in frame ${String(frame)}`);
      }
      if (document.querySelector(skeleton) !== null)
        found.push(`skeleton in frame ${String(frame)}`);
    }
    return found;
  });
  expect(problems).toEqual([]);
  await expect(page.getByTestId("task-panel-bot-row")).toContainText(
    "Inspect project",
  );
  await expectChatHeld(page);
});

const BOTS_SECTION =
  '[data-testid="epic-sidebar-column"] [data-left-panel-section-id="bots"]';

interface BotFrame {
  readonly commentsEmpty: boolean;
  /** The Bots section's heading and its count, as new-task-real-screen reads it. */
  readonly heading: string | null;
  readonly rowChatIds: readonly (string | null)[];
  /** The mascots painted in the canvas tab strip's tabs. */
  readonly tabMascotIds: readonly (string | null)[];
  readonly bubbles: readonly string[];
}

/** Samples the Bots heading, its rows and the bubbles in every frame. */
async function recordBotFrames(page: Page): Promise<void> {
  await page.evaluate(
    ([section, bubble]) => {
      const frames: BotFrame[] = [];
      Reflect.set(window, "__botFrames", frames);
      const painted = (element: Element): boolean => {
        const { width, height } = element.getBoundingClientRect();
        return (
          width > 0 &&
          height > 0 &&
          element.checkVisibility({
            checkOpacity: true,
            checkVisibilityCSS: true,
          })
        );
      };
      const tick = (): void => {
        frames.push({
          heading:
            document.querySelector(`${section} p`)?.parentElement
              ?.textContent ?? null,
          commentsEmpty: Array.from(
            document.querySelectorAll('[data-testid="epic-comments-empty"]'),
          ).some(painted),
          rowChatIds: Array.from(
            document.querySelectorAll(
              `${section} [data-testid="task-panel-bot-row"]`,
            ),
          )
            .filter(painted)
            .map((row) => row.getAttribute("data-chat-id")),
          tabMascotIds: Array.from(
            document.querySelectorAll(
              '[data-testid="tab-strip"] [role="tab"] [data-testid^="bot-mascot-"]',
            ),
          )
            .filter(painted)
            .map((mascot) => mascot.getAttribute("data-testid")),
          bubbles: Array.from(document.querySelectorAll(bubble))
            .filter(painted)
            .map((node) => node.textContent),
        });
        requestAnimationFrame(tick);
      };
      requestAnimationFrame(tick);
    },
    [BOTS_SECTION, BUBBLE],
  );
}

/** The frames sampled since the last call. */
async function takeBotFrames(page: Page): Promise<readonly BotFrame[]> {
  const frames = await page.evaluate(() => {
    const all = Reflect.get(window, "__botFrames") as BotFrame[];
    return all.splice(0, all.length);
  });
  expect(frames.length).toBeGreaterThan(0);
  return frames;
}

async function createdChatId(page: Page): Promise<string> {
  const created = await page.evaluate(() =>
    window.__newTaskRealScreen?.created(),
  );
  if (created === null || created === undefined)
    throw new Error("expected the create to have reached the host");
  return created.chatId;
}

async function expectBotFrames(
  page: Page,
  chatId: string,
  stage: string,
  withComments: boolean,
): Promise<void> {
  await nextFrames(page, 10);
  (await takeBotFrames(page)).forEach((frame, index) => {
    const where = `${stage}, frame ${String(index)}`;
    if (withComments)
      expect(frame.commentsEmpty, `Comments panel ${where}`).toBe(true);
    expect(frame.rowChatIds, `bot row ${where}`).toEqual([chatId]);
    expect(frame.tabMascotIds, `tab mascot ${where}`).toEqual([
      `bot-mascot-${chatId}`,
    ]);
    expect(frame.heading, `Bots heading ${where}`).toMatch(/bots\s*1$/i);
  });
}

async function subscriptionCount(page: Page): Promise<number> {
  return (await chatTransport(page)).filter(
    (line) => line === "stream:chat.subscribe",
  ).length;
}

const FIRST_REPLY = "Release branch is clean.";

test("a chat open with the first message in it keeps one bot row and a Bots count of 1, in every frame, from the early chat through the bot's record and the first reply", async ({
  page,
}) => {
  await sendAndGrant(page, "ack=held&pending=1&started=1&holdBot=1");
  await page.evaluate(() => window.__newTaskChat?.deliverChatSnapshot());
  const chatId = await createdChatId(page);
  await expectChatHeld(page);
  await recordBotFrames(page);
  await expectBotFrames(page, chatId, "chat open", false);

  // The task's snapshot is in; the bot's record is not.
  await page.evaluate(() => window.__newTaskRealScreen?.deliverSnapshot());
  await expectBotFrames(page, chatId, "snapshot, no record", false);

  await page.evaluate(() => window.__newTaskChat?.deliverBotRecord());
  await expect(page.getByTestId("task-panel-bot-row")).toContainText(
    "Inspect project",
  );
  await expectBotFrames(page, chatId, "record", false);
  await expectChatHeld(page);

  // The host answers the first message on the chat's stream: the same first
  // row and one new reply, with no new stream.
  const subscribed = await subscriptionCount(page);
  const stable = {
    composer: await page.locator("[data-chat-composer]").elementHandle(),
    sidebar: await page.getByTestId("epic-sidebar-column").elementHandle(),
  };
  await page.evaluate(
    (text) => window.__newTaskChat?.deliverChatReply(text),
    FIRST_REPLY,
  );
  await expect(page.getByText(FIRST_REPLY)).toBeVisible();
  await expectBotFrames(page, chatId, "reply", false);
  await expectChatHeld(page);
  const kept = await page.evaluate(
    ([composer, sidebar]) =>
      composer === document.querySelector("[data-chat-composer]") &&
      sidebar === document.querySelector('[data-testid="epic-sidebar-column"]'),
    [stable.composer, stable.sidebar],
  );
  expect(kept, "the composer and the sidebar are the same nodes").toBe(true);
  expect(await subscriptionCount(page)).toBe(subscribed);
  // The host started the first message, so nothing is sent for it.
  expect(await sentMessages(page)).toEqual([]);
});

test("a first reply that arrives before the bot's record leaves the one bot row not Working, the Comments panel empty throughout, and Git Diff's Add folder available, with nothing sent or subscribed again", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 1400 });
  await sendAndGrant(
    page,
    "ack=held&pending=1&started=1&holdBot=1&folders=none&stack=panels&comments=1",
  );
  await page.evaluate(() => window.__newTaskChat?.deliverChatSnapshot());
  const chatId = await createdChatId(page);
  await expectChatHeld(page);
  await recordBotFrames(page);
  const row = page.getByTestId("task-panel-bot-row");
  await expectBotFrames(page, chatId, "chat open", true);

  const subscribed = await subscriptionCount(page);
  // The host answers before the task's snapshot and before the bot's record.
  await page.evaluate(
    (text) => window.__newTaskChat?.deliverChatReply(text),
    FIRST_REPLY,
  );
  await expect(page.getByText(FIRST_REPLY)).toBeVisible();
  await expectBotFrames(page, chatId, "reply, no snapshot", true);

  await expectChatHeld(page);
  const addFolder = page
    .getByTestId("git-diff-no-folders")
    .getByRole("button", { name: "Add folder" });
  const expectIdleAndEditable = async (): Promise<void> => {
    await expect(row).toHaveCount(1);
    await expect(row).not.toContainText("Working");
    await expect(addFolder).toBeVisible();
    await expect(addFolder).not.toHaveAttribute("aria-disabled", "true");
    await expect(addFolder).toBeEnabled();
  };
  await expectIdleAndEditable();
  expect(await subscriptionCount(page)).toBe(subscribed);
  expect(await sentMessages(page)).toEqual([]);

  await page.evaluate(() => window.__newTaskRealScreen?.deliverSnapshot());
  await expectBotFrames(page, chatId, "reply, snapshot, no record", true);
  await expectChatHeld(page);
  await expectIdleAndEditable();

  await page.evaluate(() => window.__newTaskChat?.deliverBotRecord());
  await expect(row).toContainText("Inspect project");
  await expectBotFrames(page, chatId, "reply, record", true);
  await expectChatHeld(page);
  await expectIdleAndEditable();
  expect(await subscriptionCount(page)).toBe(subscribed);
  expect(await sentMessages(page)).toEqual([]);
});

test("a message queued before the create is answered stays second behind a first message the chat stores late, and goes out once", async ({
  page,
}) => {
  await sendFirst(page, "ack=held&pending=1&started=1&holdBot=1");
  const box = page
    .locator("[data-chat-composer] [contenteditable=true]")
    .filter({ visible: true });
  await box.click();
  await page.keyboard.type(FOLLOW_UP);
  await page.keyboard.press("Enter");
  const bubbles = page.locator(BUBBLE);
  await expect(bubbles).toHaveCount(2);
  await expect(bubbles.nth(0)).toContainText(FIRST_MESSAGE);
  await expect(bubbles.nth(1)).toContainText(FOLLOW_UP);
  await recordBotFrames(page);

  await answerAndGrant(page);
  await nextFrames(page, 5);
  // The chat stores the first message only now.
  await page.evaluate(() => window.__newTaskChat?.deliverChatSnapshot());
  // The chat has recorded the first message: the queued one goes out now,
  // once, before the task's snapshot or the bot's record.
  await expect
    .poll(() => sentMessages(page))
    .toEqual([`chat.send ${FOLLOW_UP}`]);
  await nextFrames(page, 5);
  expect(await sentMessages(page)).toEqual([`chat.send ${FOLLOW_UP}`]);
  await page.evaluate(() => window.__newTaskRealScreen?.deliverSnapshot());
  await nextFrames(page, 5);
  await page.evaluate(() => window.__newTaskChat?.deliverBotRecord());
  await expect(page.getByTestId("task-panel-bot-row")).toContainText(
    "Inspect project",
  );
  await nextFrames(page, 10);

  (await takeBotFrames(page)).forEach((frame, index) => {
    expect(frame.bubbles, `bubbles in frame ${String(index)}`).toEqual([
      expect.stringContaining(FIRST_MESSAGE),
      expect.stringContaining(FOLLOW_UP),
    ]);
  });
  expect(await sentMessages(page)).toEqual([`chat.send ${FOLLOW_UP}`]);
});

test("Stop pressed in a chat that is idle before the task's snapshot and bot record sends nothing, and both messages go out once, in order, as soon as the snapshot arrives without waiting for the bot record", async ({
  page,
}) => {
  await sendAndGrant(page, "ack=held&pending=1&holdBot=1");
  await page.evaluate(() => window.__newTaskChat?.deliverChatSnapshot());
  const box = page
    .locator("[data-chat-composer] [contenteditable=true]")
    .filter({ visible: true });
  await box.click();
  await page.keyboard.type(FOLLOW_UP);
  await page.keyboard.press("Enter");
  const bubbles = page.locator(BUBBLE);
  await expect(bubbles).toHaveCount(2);
  await expect(bubbles.nth(0)).toContainText(FIRST_MESSAGE);
  await expect(bubbles.nth(1)).toContainText(FOLLOW_UP);

  const stops = async (): Promise<number> =>
    (await chatTransport(page)).filter((line) => line === "chat.stop").length;
  const stop = page.getByTestId("chat-stop-button").filter({ visible: true });
  await expect(stop).toHaveCount(1);
  const { x, y } = await centreOf(stop);
  await page.mouse.click(x, y);
  await nextFrames(page, 5);
  expect(await stops()).toBe(0);
  expect(await sentMessages(page)).toEqual([]);

  // The task's snapshot and the writable chat are in; the independent bot
  // record is still held, and delivery does not wait for it.
  const sentInOrder = [`chat.send ${FIRST_MESSAGE}`, `chat.send ${FOLLOW_UP}`];
  await page.evaluate(() => window.__newTaskRealScreen?.deliverSnapshot());
  await expect.poll(() => sentMessages(page)).toEqual(sentInOrder);
  await nextFrames(page, 5);
  expect(await sentMessages(page)).toEqual(sentInOrder);
  expect(await stops()).toBe(0);
  await expect(bubbles).toHaveCount(2);

  await page.evaluate(() => window.__newTaskChat?.deliverBotRecord());
  await expect(page.getByTestId("task-panel-bot-row")).toContainText(
    "Inspect project",
  );
  await nextFrames(page, 10);
  expect(await sentMessages(page)).toEqual(sentInOrder);
  expect(await stops()).toBe(0);
  await expect(bubbles).toHaveCount(2);
});
