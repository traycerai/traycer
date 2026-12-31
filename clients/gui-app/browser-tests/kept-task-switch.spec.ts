import {
  expect,
  test,
  type CDPSession,
  type Locator,
  type Page,
} from "@playwright/test";
import type { TiptapEditorHTMLElement } from "@tiptap/core";
import {
  boxOf,
  centreOf,
  expectFixtureMessageButtonsPosition,
  fixture,
  nextFrames,
  recordTileCrashes,
  wheelsDelivered,
} from "./support/fixtures.ts";
import {
  NOTHING_IN_CHATS,
  RESTYLED_IN_CHATS,
  restyledDuring,
} from "./support/restyled-elements.ts";
import { chooseQueueSize } from "./support/message-queue.ts";

/**
 * Two open tasks, each with its bot's chat, and the shortcut that switches
 * between them (Alt and the tab's number). The page is
 * `src/__tests__/browser/new-draft-shortcut.tsx`: the real keybinding provider,
 * focus coordinator, `TopLevelTabHost` and `ChatTile`. Both tasks are made on
 * the Start Page, as a person makes them.
 *
 * What a person must not notice of a switch, whatever way the hidden task is
 * hidden: where focus and keys go, that nothing hidden can be clicked, scrolled
 * or tabbed into, and that a task comes back with its draft, caret, selection
 * and reading place. `kept-thread-switch.spec.ts` holds the transcript's own
 * claims (content arriving and windows resized while hidden).
 */

const RECORD = '[data-testid^="stable-tile-surface-record-"]';
const BOX = '[data-chat-composer] [contenteditable="true"]';
const SCROLLER = '[data-testid="chat-messages-scroll"]';
const MODEL_PICKER_SHORTCUT =
  process.platform === "darwin" ? "Control+Alt+m" : "Alt+Shift+M";
const CAPSULE = '[data-testid="courier-bubble-line"]';
/** The window's first pixel, which no chat reaches. */
const OFF_THE_CHAT: readonly [number, number] = [0, 0];
/** Subpixel layout only: two layouts of one box can round a top differently. */
const HELD_PX = 1;
/**
 * The caret leaves one task's message box for the other's, which restyles both
 * boxes however a task is hidden.
 */
const RESTYLED_BY_THE_CARET = 60;
/** What the pointer's own row draws for it: the capsule, its keys, the outline. */
const RESTYLED_BY_THE_POINTER = 60;
/** Reduced motion leaves the colours of an outline fading. */
const NO_FADES = "*, *::before, *::after { transition: none !important; }";

interface Task {
  /** The number the task's tab answers to. */
  readonly digit: 1 | 2;
  readonly chatId: string;
  readonly record: Locator;
  readonly box: Locator;
  readonly scroller: Locator;
}

test.describe.configure({ mode: "default" });
// A trace cannot survive a context that a group of tests shares.
test.use({ trace: "off" });

let page: Page;
let keys: CDPSession;
let first: Task;
let second: Task;
let tileCrashes: readonly string[] = [];

function reply(name: string): string {
  return Array.from(
    { length: 60 },
    (_unused, i) => `${name} paragraph ${String(i + 1)} *of* the **answer**.`,
  ).join("\n\n");
}

/** The shown Start Page's first message, sent, and its task opened to an answered chat. */
async function openTask(
  chatPage: Page,
  digit: 1 | 2,
  name: string,
): Promise<Task> {
  const editor = chatPage.locator(
    '[data-visible="true"] [data-testid="composer-editor"]',
  );
  await expect(editor).toBeVisible();
  await editor.click();
  await chatPage.keyboard.type(`${name} question`);
  const earlier = await chatPage.evaluate<string | null>(
    "window.__newTaskRealScreen.created()?.epicId ?? null",
  );
  await chatPage.keyboard.press("Enter");
  await chatPage.waitForFunction(
    (before) =>
      ![null, before].includes(
        window.__newTaskRealScreen?.created()?.epicId ?? null,
      ),
    earlier,
  );
  if (digit === 1) {
    await chatPage.evaluate(
      "window.__reserved = window.__newTaskRealScreen.reserved()",
    );
    await chatPage.evaluate("window.__newTaskRealScreen.acknowledge()");
    await chatPage.waitForFunction(
      "window.__newTaskRealScreen.claimsFor(window.__reserved.tabId, window.__reserved.epicId) === 1",
    );
    await chatPage.evaluate("window.__newTaskRealScreen.grantOwnership()");
  }
  await chatPage.waitForFunction(
    `window.__newTaskChat.transport().filter((line) => line === "stream:chat.subscribe").length === ${String(digit)}`,
  );
  await chatPage.evaluate("window.__newTaskRealScreen.deliverSnapshot()");
  await chatPage.evaluate("window.__newTaskChat.deliverChatSnapshot()");
  await chatPage.evaluate(
    (text) => window.__newTaskChat?.deliverChatReply(text),
    reply(name),
  );
  const shown = chatPage.locator(`${RECORD}[aria-hidden="false"]`);
  await expect(shown).toContainText(`${name} paragraph 60`);
  const testId = await shown.getAttribute("data-testid");
  const record = chatPage.locator(`[data-testid="${String(testId)}"]`);
  const chatId = await chatPage.evaluate(
    () => window.__newTaskRealScreen?.created()?.chatId,
  );
  if (!chatId) throw new Error("task has no chat");
  return {
    chatId,
    digit,
    record,
    box: record.locator(BOX),
    scroller: record.locator(SCROLLER),
  };
}

async function show(task: Task): Promise<void> {
  const chatPage = task.record.page();
  await chatPage.keyboard.press(`Alt+Digit${String(task.digit)}`);
  await expect(task.record).toHaveAttribute("aria-hidden", "false");
  await nextFrames(chatPage, 4);
}

/** Alt and the tab's number, and then `text`, with no wait between any of the keys. */
async function switchAndTypeAtOnce(task: Task, text: string): Promise<void> {
  const alt = { key: "Alt", code: "AltLeft", windowsVirtualKeyCode: 18 };
  const digit = {
    key: String(task.digit),
    code: `Digit${String(task.digit)}`,
    windowsVirtualKeyCode: 48 + task.digit,
    modifiers: 1,
  };
  await Promise.all([
    keys.send("Input.dispatchKeyEvent", {
      type: "rawKeyDown",
      modifiers: 1,
      ...alt,
    }),
    keys.send("Input.dispatchKeyEvent", { type: "rawKeyDown", ...digit }),
    keys.send("Input.dispatchKeyEvent", { type: "keyUp", ...digit }),
    keys.send("Input.dispatchKeyEvent", { type: "keyUp", ...alt }),
    ...Array.from(text).flatMap((char) => {
      const key = {
        key: char,
        code: `Key${char.toUpperCase()}`,
        windowsVirtualKeyCode: char.toUpperCase().charCodeAt(0),
      };
      return [
        keys.send("Input.dispatchKeyEvent", {
          type: "keyDown",
          text: char,
          unmodifiedText: char,
          ...key,
        }),
        keys.send("Input.dispatchKeyEvent", { type: "keyUp", ...key }),
      ];
    }),
  ]);
}

async function clearBox(task: Task): Promise<void> {
  await show(task);
  await task.box.click();
  await page.keyboard.press("ControlOrMeta+A");
  await page.keyboard.press("Delete");
  await expect(task.box).toHaveText("");
}

async function expectFocusIn(task: Task): Promise<void> {
  await expect(task.box).toBeFocused();
}

/** More presses than it takes from a task's message box past the other task. */
const PRESSES = 15;

/**
 * Presses `key` again and again, and says where the page saw each press lead,
 * as far as the first place that isn't between the two tasks. Tab reaches the
 * page's end there, and the browser puts the focus back on the first control by
 * itself: at once, or after the next press.
 */
async function walk(key: "Tab" | "Shift+Tab"): Promise<readonly string[]> {
  await page.evaluate(
    ({ presses, tasks }) => {
      const inHidden =
        ':is([data-testid^="stable-tile-surface-record-"][aria-hidden="true"], [data-surface-ref][data-visible="false"]) *';
      const records = Array.from(document.querySelectorAll(tasks));
      const isBeyondBoth = (at: Element): boolean =>
        at === document.body ||
        [
          Node.DOCUMENT_POSITION_PRECEDING,
          Node.DOCUMENT_POSITION_FOLLOWING,
        ].some((side) =>
          records.every((each) => each.compareDocumentPosition(at) === side),
        );
      const led: string[] = [];
      Reflect.set(window, "__led", led);
      let last = document.activeElement;
      const note = (event: KeyboardEvent): void => {
        if (event.key !== "Tab") return;
        const at = document.activeElement;
        // A hidden task that only hands the focus back leaves the person stuck
        // beside it.
        if (at === last || at === null) led.push("nowhere");
        else if (at.matches(inHidden)) led.push("hidden task");
        else led.push(isBeyondBoth(at) ? "beyond both" : "on");
        last = at;
        if (led.length === presses || led.at(-1) === "beyond both")
          window.removeEventListener("keyup", note);
      };
      window.addEventListener("keyup", note);
    },
    { presses: PRESSES, tasks: RECORD },
  );
  for (let i = 0; i < PRESSES; i += 1) await page.keyboard.press(key);
  return page.evaluate<readonly string[]>("window.__led");
}

interface PaintedFrame {
  readonly scrollTop: number;
  readonly fromEnd: number;
  /** The first row the top of the transcript crosses, and where it stands. */
  readonly row: string | null;
  readonly rowTop: number;
  /** Where the message box and all that is docked on it begin. */
  readonly dockTop: number;
}

/**
 * Every frame in which the task is painted, from now on, read after the
 * frame's size callbacks have run: as the person sees it.
 */
async function recordFrames(task: Task): Promise<void> {
  await task.record.evaluate((record) => {
    const frames: PaintedFrame[] = [];
    Reflect.set(window, "__paintedFrames", frames);
    const read = (): void => {
      const style = getComputedStyle(record);
      if (
        record.getAttribute("aria-hidden") === "true" ||
        style.visibility === "hidden" ||
        style.opacity === "0"
      )
        return;
      const scroller = record.querySelector(
        '[data-testid="chat-messages-scroll"]',
      );
      const dock = record.querySelector("[data-chat-lower-surfaces-overlay]");
      if (scroller === null || dock === null) return;
      const top = scroller.getBoundingClientRect().top;
      const row = Array.from(
        scroller.querySelectorAll<HTMLElement>("[data-row-key]"),
      ).find((each) => each.getBoundingClientRect().bottom > top + 1);
      frames.push({
        scrollTop: scroller.scrollTop,
        fromEnd:
          scroller.scrollHeight - scroller.clientHeight - scroller.scrollTop,
        row: row?.dataset.rowKey ?? null,
        rowTop: (row?.getBoundingClientRect().top ?? top) - top,
        dockTop: dock.getBoundingClientRect().top,
      });
    };
    const tick = (): void => {
      if (Reflect.get(window, "__paintedFrames") !== frames) return;
      const observer = new ResizeObserver(() => {
        observer.disconnect();
        read();
      });
      observer.observe(document.documentElement);
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });
}

async function takeFrames(): Promise<readonly PaintedFrame[]> {
  await nextFrames(page, 20);
  const frames = await page.evaluate(() => {
    const seen = Reflect.get(window, "__paintedFrames") as PaintedFrame[];
    Reflect.deleteProperty(window, "__paintedFrames");
    return seen;
  });
  expect(frames.length).toBeGreaterThan(5);
  return frames;
}

/** The first painted frame already shows what the last one does. */
function expectHeldFromFirstFrame(frames: readonly PaintedFrame[]): void {
  const settled = frames[frames.length - 1];
  frames.forEach((frame, index) => {
    const where = `frame ${String(index)} of ${String(frames.length)}`;
    expect(frame.row, where).toBe(settled.row);
    expect(Math.abs(frame.rowTop - settled.rowTop), where).toBeLessThanOrEqual(
      HELD_PX,
    );
    expect(
      Math.abs(frame.dockTop - settled.dockTop),
      where,
    ).toBeLessThanOrEqual(HELD_PX);
  });
}

async function openTasks(
  chatPage: Page,
  position: "above" | "beside",
): Promise<[Task, Task]> {
  await chooseQueueSize(chatPage, "full");
  const placement = position === "beside" ? "&messageButtons=beside" : "";
  await chatPage.goto(
    `${fixture("new-draft-shortcut")}?ack=held&started=1${placement}`,
  );
  if (position === "beside")
    await expectFixtureMessageButtonsPosition(chatPage, "beside");
  const one = await openTask(chatPage, 1, "First");
  await chatPage.keyboard.press("ControlOrMeta+N");
  const two = await openTask(chatPage, 2, "Second");
  await show(one);
  await expect(two.record).toHaveAttribute("aria-hidden", "true");
  return [one, two];
}

test.beforeAll(async ({ browser }) => {
  const context = await browser.newContext({
    viewport: { width: 1280, height: 800 },
  });
  page = await context.newPage();
  tileCrashes = recordTileCrashes(page);
  keys = await context.newCDPSession(page);
  [first, second] = await openTasks(page, "above");
});

test.afterAll(async () => {
  await page.context().close();
});

test.beforeEach(async () => {
  await clearBox(second);
  await clearBox(first);
});

test.afterEach(() => {
  expect(tileCrashes, "a tile crashed").toEqual([]);
});

test("the bot row is there in every picture of the arriving chat", async () => {
  for (const task of [second, first]) {
    const seen = await task.record.evaluateHandle((chat) => {
      const frames: (string | null)[] = [];
      function sample() {
        if (chat.getAttribute("aria-hidden") === "false") {
          const row = document.querySelector(
            '[data-surface-kind="epic"][data-visible="true"] [data-testid="task-panel-bot-row"]',
          );
          const box = row?.getBoundingClientRect();
          const hit =
            box &&
            document.elementFromPoint(
              box.x + box.width / 2,
              box.y + box.height / 2,
            );
          frames.push(
            hit && row?.contains(hit) ? row.getAttribute("data-chat-id") : null,
          );
        }
        if (frames.length < 5) requestAnimationFrame(sample);
      }
      requestAnimationFrame(sample);
      return frames;
    });
    await show(task);
    await page.waitForFunction((frames) => frames.length === 5, seen);
    const frames = await seen.jsonValue();
    await seen.dispose();
    expect.soft(frames).toEqual(Array.from({ length: 5 }, () => task.chatId));
  }
});

test("keys pressed right behind a switch land in the arriving task's message box, and each task keeps its own draft", async () => {
  await page.keyboard.type("kept");
  await switchAndTypeAtOnce(second, "abc");
  await expect(second.box).toHaveText("abc");
  await expectFocusIn(second);
  await expect(first.box).toHaveText("kept");
  // The box these keys reach is the one the record holds beside its chat, as
  // it does for a restored draft.
  await expect(
    second.record.locator("[data-chat-lower-surfaces-overlay]").locator(BOX),
  ).toBeFocused();

  await switchAndTypeAtOnce(first, "xyz");
  await expect(first.box).toHaveText("keptxyz");
  await expectFocusIn(first);
  await expect(second.box).toHaveText("abc");
});

test("keys pressed while passing through a task land in the one the person ends on", async () => {
  await Promise.all([
    switchAndTypeAtOnce(second, ""),
    switchAndTypeAtOnce(first, "back"),
  ]);
  await expect(first.box).toHaveText("back");
  await expectFocusIn(first);
  await expect(second.box).toHaveText("");
});

/**
 * Waits until the editor of the task's box itself has `selected`, behind the
 * text `before`. The browser moves the caret at the key and tells the editor
 * afterwards. No person leaves in between, a test does.
 */
async function expectEditorSelection(
  task: Task,
  before: string,
  selected: string,
): Promise<void> {
  await expect
    .poll(() =>
      task.box.evaluate((box: TiptapEditorHTMLElement) => {
        const state = box.editor?.state;
        if (state === undefined) return null;
        const { from, to } = state.selection;
        return {
          before: state.doc.textBetween(0, from),
          selected: state.doc.textBetween(from, to),
        };
      }),
    )
    .toEqual({ before, selected });
}

/** Leaves the task and comes back, `selected` + `rest` in its box and `selected` selected. */
async function leaveWithSelection(
  selected: string,
  rest: string,
): Promise<void> {
  // For 200 ms after a box got the focus with no click, the editor takes a
  // caret at its start for the browser's own reset and undoes it
  // (prosemirror-view, `DOMObserver.flush`). Home would then do nothing.
  await first.box.click();
  await page.keyboard.press("ControlOrMeta+A");
  await page.keyboard.type(selected + rest);
  await page.keyboard.press("Home");
  for (let i = 0; i < selected.length; i += 1)
    await page.keyboard.press("Shift+ArrowRight");
  await expectEditorSelection(first, "", selected);
  await show(second);
  await show(first);
}

test(
  "a task shown again has its selection and its caret where they were",
  checkSelectionAndCaret,
);

async function checkSelectionAndCaret(): Promise<void> {
  // The app puts the caret at the end the first time it gives a box the focus
  // itself. This is about every return after that one.
  await leaveWithSelection("the", " first return");
  await leaveWithSelection("one", " two three");
  await page.keyboard.type("X");
  await expect(first.box).toHaveText("X two three");

  for (let i = 0; i < 4; i += 1) await page.keyboard.press("ArrowRight");
  await expectEditorSelection(first, "X two", "");
  await show(second);
  await show(first);
  await page.keyboard.type("Y");
  await expect(first.box).toHaveText("X twoY three");
}

test("undo in a task shown again takes back that task's last typing and no other's", async () => {
  await page.keyboard.type("one two three");
  // The editor makes one step of changes that touch and follow each other
  // closely. Away from the text before it, the X is a step of its own.
  await page.keyboard.press("Home");
  await expectEditorSelection(first, "", "");
  await page.keyboard.type("X");
  await expect(first.box).toHaveText("Xone two three");
  await show(second);
  await page.keyboard.type("beta");
  await show(first);
  // Pressed once: a second press could reach past a step that is not the person's.
  await page.keyboard.press("ControlOrMeta+Z");
  await expect(first.box).toHaveText("one two three");
  await expect(second.box).toHaveText("beta");
});

test("a task left with its suggestions or its model picker open comes back with them closed", async () => {
  const suggestions = page.getByRole("option");
  await page.keyboard.type("@");
  await expect(suggestions).not.toHaveCount(0);
  await show(second);
  await expect(suggestions).toHaveCount(0);
  await show(first);
  await expect(first.box).toHaveText("@");
  await expect(suggestions).toHaveCount(0);

  const openIn = (task: Task): Locator =>
    task.record.locator('[aria-haspopup="dialog"][aria-expanded="true"]');
  await page.keyboard.press(MODEL_PICKER_SHORTCUT);
  await expect(openIn(first)).toHaveCount(1);
  // An open picker keeps Alt and a digit for its own thinking levels.
  await page.keyboard.press("ControlOrMeta+Shift+BracketRight");
  await expect(second.record).toHaveAttribute("aria-hidden", "false");
  await nextFrames(page, 4);
  await expect(openIn(first)).toHaveCount(0);
  await page.keyboard.press(MODEL_PICKER_SHORTCUT);
  await expect(openIn(second)).toHaveCount(1);
  await expect(openIn(first)).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(openIn(second)).toHaveCount(0);
  await show(first);
  await expect(openIn(first)).toHaveCount(0);
});

test("a click and a wheel reach the shown task and nothing of the hidden one", async () => {
  for (const [shown, hidden] of [
    [first, second],
    [second, first],
  ] as const) {
    await show(shown);
    await hidden.record.evaluate((record) => {
      Reflect.set(window, "__hiddenEvents", 0);
      for (const type of ["pointerdown", "click", "pointermove", "wheel"])
        record.addEventListener(
          type,
          () => {
            // Both rounds listen, and each task is the shown one in one of them.
            if (record.getAttribute("aria-hidden") !== "true") return;
            Reflect.set(
              window,
              "__hiddenEvents",
              Reflect.get(window, "__hiddenEvents") + 1,
            );
          },
          { capture: true, passive: true },
        );
    });
    const found = await shown.record.evaluate((record) => {
      const hiddenPart =
        '[data-testid^="stable-tile-surface-record-"][aria-hidden="true"], [data-surface-ref][data-visible="false"]';
      const { left, top, width, height } = record.getBoundingClientRect();
      let inShown = 0;
      let inHidden = 0;
      for (let x = 0.05; x < 1; x += 0.1)
        for (let y = 0.05; y < 1; y += 0.1) {
          const stack = document.elementsFromPoint(
            left + width * x,
            top + height * y,
          );
          if (stack.some((each) => record.contains(each))) inShown += 1;
          if (stack.some((each) => each.closest(hiddenPart) !== null))
            inHidden += 1;
        }
      return { inShown, inHidden };
    });
    expect(found).toEqual({ inShown: 100, inHidden: 0 });

    const hiddenTop = await hidden.scroller.evaluate((node) => node.scrollTop);
    const middle = await centreOf(shown.scroller);
    await page.mouse.move(middle.x, middle.y);
    const before = await shown.scroller.evaluate((node) => node.scrollTop);
    await wheelsDelivered(page, [{ deltaX: 0, deltaY: -300 }], 0);
    await expect
      .poll(() => shown.scroller.evaluate((node) => node.scrollTop))
      .toBeLessThan(before);
    expect(await hidden.scroller.evaluate((node) => node.scrollTop)).toBe(
      hiddenTop,
    );

    const { x, y } = await centreOf(shown.box);
    await page.mouse.click(x, y);
    await expectFocusIn(shown);
    expect(await page.evaluate("window.__hiddenEvents")).toBe(0);
  }
});

test(
  "Tab, Shift+Tab and code never move focus into the hidden task",
  checkHiddenFocus,
);

async function checkHiddenFocus(): Promise<void> {
  // The second task comes after the first in the page.
  for (const { shown, hidden, key } of [
    { shown: second, hidden: first, key: "Shift+Tab" },
    { shown: first, hidden: second, key: "Tab" },
  ] as const) {
    await show(shown);
    await shown.box.focus();
    const led = await walk(key);
    expect(led.length, key).toBeGreaterThan(3);
    expect(led, key).toEqual([
      ...Array.from({ length: led.length - 1 }, () => "on"),
      "beyond both",
    ]);
    const took = await hidden.record.evaluate((record) => {
      const heard: string[] = [];
      const hear = (event: Event): void => {
        if (event.target instanceof Node && record.contains(event.target))
          heard.push(event.type);
      };
      for (const type of ["focus", "focusin"])
        document.addEventListener(type, hear, true);
      const candidates = Array.from(
        record.querySelectorAll<HTMLElement>(
          'button, a[href], [contenteditable="true"], [tabindex]',
        ),
      );
      const focused = candidates.filter((each) => {
        each.focus();
        return document.activeElement === each;
      }).length;
      for (const type of ["focus", "focusin"])
        document.removeEventListener(type, hear, true);
      return { candidates: candidates.length, focused, heard };
    });
    expect(took.candidates).toBeGreaterThan(3);
    expect(took.focused).toBe(0);
    // Nobody in the app hears of it either, or the hidden task's pane becomes
    // the active one and the app goes back to that task.
    expect(took.heard).toEqual([]);
    await nextFrames(page, 20);
    await expect(shown.record).toHaveAttribute("aria-hidden", "false");
    await expect(hidden.record).toHaveAttribute("aria-hidden", "true");
  }
}

test("a task left in the middle of its transcript comes back there in its first painted frame", async () => {
  const { x, y } = await centreOf(first.scroller);
  await page.mouse.move(x, y);
  const end = await first.scroller.evaluate((node) => {
    node.scrollTop = node.scrollHeight;
    return node.scrollTop;
  });
  await wheelsDelivered(page, [{ deltaX: 0, deltaY: -end / 2 }], 0);
  await nextFrames(page, 20);
  const left = await first.scroller.evaluate((node) => node.scrollTop);
  expect(left).toBeGreaterThan(0);
  expect(left).toBeLessThan(end);
  await show(second);
  await recordFrames(first);
  await show(first);
  const frames = await takeFrames();
  expectHeldFromFirstFrame(frames);
  expect(Math.abs(frames[0].scrollTop - left)).toBeLessThanOrEqual(HELD_PX);
});

test("a task whose message box gained a queued message while hidden comes back at its end, in place from its first painted frame", async () => {
  await show(second);
  // In the Detailed view a queued message grows the dock, whose queue is its
  // full row here.
  await second.record.getByTestId("courier-detailed-view-toggle").click();
  await nextFrames(page, 10);
  const { x, y } = await centreOf(second.scroller);
  await page.mouse.move(x, y);
  const height = await second.scroller.evaluate((node) => node.scrollHeight);
  await wheelsDelivered(page, [{ deltaX: 0, deltaY: height }], 0);
  await expect
    .poll(() =>
      second.scroller.evaluate(
        (node) => node.scrollHeight - node.clientHeight - node.scrollTop,
      ),
    )
    .toBeLessThanOrEqual(HELD_PX);
  await second.box.click();
  await page.keyboard.type("a follow-up");
  await page.keyboard.press("Enter");
  await page.waitForFunction(
    'window.__newTaskChat.transport().includes("chat.send a follow-up")',
  );
  await nextFrames(page, 20);
  const dock = second.record.locator("[data-chat-lower-surfaces-overlay]");
  const before = await boxOf(dock);
  await show(first);
  await page.evaluate("window.__newTaskChat.deliverFollowUpQueued()");
  await nextFrames(page, 10);
  await recordFrames(second);
  await show(second);
  const frames = await takeFrames();
  expectHeldFromFirstFrame(frames);
  expect(frames[0].fromEnd).toBeLessThanOrEqual(HELD_PX);
  await expect(second.record.getByTestId("queued-message-row")).toHaveCount(1);
  expect(frames[0].dockTop).toBeLessThan(before.y - 10);
  // The cases below look at bubbles, which the Detailed view has none of.
  await second.record.getByTestId("courier-detailed-view-toggle").click();
  await expect(second.record.locator("[data-courier-bubble]")).not.toHaveCount(
    0,
  );
});

test("a switch between two tasks made on the Start Page restyles next to nothing in their chats", async () => {
  await movePointer(...OFF_THE_CHAT);
  const [inSecond, inFirst] = await restyledInChats();
  expect(inSecond).toBeLessThan(RESTYLED_IN_CHATS + RESTYLED_BY_THE_CARET);
  expect(inFirst).toBeLessThan(RESTYLED_IN_CHATS + RESTYLED_BY_THE_CARET);
});

test("the pointer coming onto a long answer or leaving it, and a switch under it, restyle next to nothing in the chats", async () => {
  const onBubble = await placeOnBubble();
  // A fade, or the bar of a message on its way, restyles its elements again in
  // every frame, and the count would say how many the machine painted.
  await page.emulateMedia({ reducedMotion: "reduce" });
  const noFades = await page.addStyleTag({ content: NO_FADES });
  for (const task of [second, first]) {
    await show(task);
    await movePointer(...OFF_THE_CHAT);
    const enters = await restyledDuring(keys, () => movePointer(...onBubble));
    await expect(
      task.record.locator("[data-courier-row-box]:hover").locator(CAPSULE),
    ).toHaveCSS("opacity", "1");
    const leaves = await restyledDuring(keys, () =>
      movePointer(...OFF_THE_CHAT),
    );
    expect(enters).toBeLessThan(RESTYLED_BY_THE_POINTER);
    expect(leaves).toBeLessThan(RESTYLED_BY_THE_POINTER);
  }
  await movePointer(...onBubble);
  const most =
    RESTYLED_IN_CHATS + RESTYLED_BY_THE_CARET + 2 * RESTYLED_BY_THE_POINTER;
  const [toSecond, toFirst] = await restyledInChats();
  expect(toSecond).toBeLessThan(most);
  expect(toFirst).toBeLessThan(most);
  await noFades.evaluate((style) => style.parentNode?.removeChild(style));
  await page.emulateMedia({ reducedMotion: null });
});

test("a task shown again has a bubble's actions ready where the pointer is, and no others, in every painted frame", async () => {
  const onBubble = await placeOnBubble();
  for (const [left, back] of [
    [onBubble, OFF_THE_CHAT],
    [onBubble, onBubble],
    [OFF_THE_CHAT, onBubble],
  ] as const) {
    await show(first);
    await movePointer(...left);
    await show(second);
    await movePointer(...back);
    await recordReadyActions(first);
    await show(first);
    await nextFrames(page, 20);
    const frames = await page.evaluate<readonly ReadyActions[]>(
      "window.__readyActions",
    );
    expect(frames.length).toBeGreaterThan(5);
    for (const frame of frames) expect(frame.ready).toEqual(frame.pointedAt);
    expect(frames.at(-1)?.ready).toHaveLength(back === onBubble ? 1 : 0);
  }
});

/** A place on the long answer, the same in both tasks. */
async function placeOnBubble(): Promise<readonly [number, number]> {
  await show(first);
  const { x, y, width, height } = await boxOf(first.scroller);
  return [x + width / 3, y + height / 2];
}

interface ReadyActions {
  /** The rows whose actions a click would reach. */
  readonly ready: readonly string[];
  /** The rows the browser has the pointer on. */
  readonly pointedAt: readonly string[];
}

/** Reads the task's rows in every frame that paints it, from now on. */
async function recordReadyActions(task: Task): Promise<void> {
  await task.record.evaluate((record, capsule) => {
    const frames: ReadyActions[] = [];
    Reflect.set(window, "__readyActions", frames);
    const rowsWhere = (holds: (row: HTMLElement) => boolean): string[] =>
      Array.from(
        record.querySelectorAll<HTMLElement>("[data-courier-row-box]"),
      ).flatMap((row) => (holds(row) ? [row.textContent.slice(0, 40)] : []));
    const read = (): void => {
      if (record.getAttribute("aria-hidden") === "true") return;
      frames.push({
        ready: rowsWhere((row) => {
          const key = row.querySelector(`${capsule} button`);
          return key !== null && getComputedStyle(key).pointerEvents === "auto";
        }),
        pointedAt: rowsWhere(
          (row) => row.matches(":hover") && row.querySelector(capsule) !== null,
        ),
      });
    };
    const tick = (): void => {
      if (Reflect.get(window, "__readyActions") !== frames) return;
      const observer = new ResizeObserver(() => {
        observer.disconnect();
        read();
      });
      observer.observe(document.documentElement);
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  }, CAPSULE);
}

/** Moves the pointer there and waits until what it changed has been painted. */
async function movePointer(x: number, y: number): Promise<void> {
  await page.mouse.move(x, y);
  await nextFrames(page, 30);
}

/** What a switch to the second task and one back restyle inside the two chats. */
async function restyledInChats(): Promise<readonly [number, number]> {
  const roundTrip = async (): Promise<readonly [number, number]> => {
    await show(second);
    await show(first);
    const there = await restyledDuring(keys, () => show(second));
    return [there, await restyledDuring(keys, () => show(first))];
  };
  const whole = await roundTrip();
  const empty = await page.addStyleTag({ content: NOTHING_IN_CHATS });
  const around = await roundTrip();
  await empty.evaluate((style) => style.parentNode?.removeChild(style));
  return [whole[0] - around[0], whole[1] - around[1]];
}

test.describe("return to the task restored at startup", () => {
  const dock = "[data-chat-lower-surfaces-overlay]";
  async function restoreTask(task: Task): Promise<void> {
    const chatPage = task.record.page();
    await show(task);
    const original = await task.box.elementHandle();
    await chatPage.evaluate(() =>
      window.__newDraftShortcut?.restoreFocusedTask(),
    );
    await chatPage.waitForFunction((box) => !box.isConnected, original);
    await original.dispose();
    await expect(task.record.locator(dock).locator(BOX)).toBeVisible();
    await expect(task.record).toContainText("First paragraph 60");
  }

  test.beforeAll(() => restoreTask(first));

  test(
    "keeps the selection and caret in the live editor",
    checkSelectionAndCaret,
  );
  test("keeps keyboard focus out of the hidden task", checkHiddenFocus);

  test("accepts letters queued with the switch and immediately after it", async () => {
    await show(second);
    await switchAndTypeAtOnce(first, "a");
    await page.keyboard.type("b");
    await expect(first.box).toHaveText("ab");
    await expectFocusIn(first);
    await expect(second.box).toHaveText("");
  });

  test("a second switch supersedes the first without losing the next letter", async () => {
    await show(second);
    await Promise.all([
      switchAndTypeAtOnce(first, ""),
      switchAndTypeAtOnce(second, "x"),
    ]);
    await expectFocusIn(second);
    await expect(second.box).toHaveText("x");
    await expect(first.box).toHaveText("");
    await show(first);
    await expectFocusIn(first);
  });

  test("limits restyles in both directions even when layout is read between commits", async () => {
    await movePointer(...OFF_THE_CHAT);
    const [away, back] = await restyledInChats();
    expect(away).toBeLessThan(RESTYLED_IN_CHATS + RESTYLED_BY_THE_CARET);
    expect(back).toBeLessThan(RESTYLED_IN_CHATS + RESTYLED_BY_THE_CARET);
  });

  test("does not hide the transcript or dock between commits", async () => {
    await movePointer(...OFF_THE_CHAT);
    await show(second);
    // Read during the first commit. Without the read Chromium can combine
    // the two changes and a whole-pane visibility flip goes undetected.
    const changed = await first.record.evaluateHandle(
      (record, selectors) => {
        const track = (selector: string) => {
          const root = record.querySelector(selector);
          if (!root) throw new Error("missing restored surface");
          const visible = [...root.querySelectorAll("*")].filter(
            (el) => getComputedStyle(el).visibility === "visible",
          );
          if (visible.length === 0) throw new Error("empty restored surface");
          return () =>
            visible.filter((el) => getComputedStyle(el).visibility === "hidden")
              .length;
        };
        const transcript = track(selectors.scroller);
        const editor = track(selectors.dock);
        const counts = { transcript: -1, editor: -1 };
        document.addEventListener(
          "task-tab-layout",
          () => {
            counts.transcript = transcript();
            counts.editor = editor();
          },
          { once: true },
        );
        return counts;
      },
      { scroller: SCROLLER, dock },
    );
    await show(first);
    const counts = await changed.jsonValue();
    await changed.dispose();
    expect.soft(counts.transcript, JSON.stringify(counts)).toBe(0);
    expect(counts.editor, JSON.stringify(counts)).toBe(0);
  });

  async function checkEditReturn(own: Task, other: Task): Promise<void> {
    const edit = own.record.locator("[data-courier-user-message-editor]");
    await expect(edit.locator('[contenteditable="true"]')).toBeFocused();
    await show(other);
    await expectFocusIn(other);
    await show(own);
    await expect(edit).toBeVisible();
    await expectFocusIn(own);
    await own.record.page().keyboard.type("z");
    await expect(own.box).toHaveText("z");
    await edit.getByRole("button", { name: "Cancel" }).click();
  }

  test("an unfinished message edit cannot reclaim focus after the return", async () => {
    const question = first.record
      .getByText("First question", { exact: true })
      .first();
    // The timestamp can cover the paragraph's center.
    await question.hover({ position: { x: 8, y: 10 } });
    await first.record
      .getByRole("button", { name: "Edit", exact: true })
      .first()
      .click();
    await checkEditReturn(first, second);
  });

  // The shared page stays on Above. Give each Beside case its own pair of restored chats.
  async function openBesideMenu(besidePage: Page) {
    await besidePage.setViewportSize({ width: 1280, height: 800 });
    const crashes = recordTileCrashes(besidePage);
    const [own, other] = await openTasks(besidePage, "beside");
    await restoreTask(own);
    const question = own.record
      .locator("[data-courier-bubble-group]")
      .filter({ hasText: "First question" });
    await question
      .locator("[data-courier-bubble-box]")
      .hover({ position: { x: 8, y: 10 } });
    const dots = question.getByRole("button", { name: "Message actions" });
    await dots.click();
    return { own, other, crashes };
  }

  test("an unfinished edit opened from the Beside menu cannot reclaim focus after the return", async ({
    page: besidePage,
  }) => {
    const { own, other, crashes } = await openBesideMenu(besidePage);
    await besidePage.getByRole("menuitem", { name: "Edit" }).click();
    await checkEditReturn(own, other);
    expect(crashes, "a tile crashed").toEqual([]);
  });

  test("switching tasks closes an open Beside message actions menu in both chats", async ({
    page: besidePage,
  }) => {
    const { own, other, crashes } = await openBesideMenu(besidePage);
    await expect(besidePage.getByRole("menu")).toBeVisible();

    await show(other);
    await expect(besidePage.getByRole("menu")).toHaveCount(0);
    await expect(
      other.record.locator('[data-courier-action-dots][aria-expanded="true"]'),
    ).toHaveCount(0);
    await expect(
      own.record.locator('[data-courier-action-dots][aria-expanded="true"]'),
    ).toHaveCount(0);
    expect(
      await besidePage.evaluate(
        () => document.activeElement?.closest('[aria-hidden="true"]') === null,
      ),
    ).toBe(true);

    await show(own);
    await expect(besidePage.getByRole("menu")).toHaveCount(0);
    await expect(
      own.record.locator('[data-courier-action-dots][aria-expanded="true"]'),
    ).toHaveCount(0);
    await expect(
      other.record.locator('[data-courier-action-dots][aria-expanded="true"]'),
    ).toHaveCount(0);
    expect(crashes, "a tile crashed").toEqual([]);
  });
});
