import { expect, test, type Locator, type Page } from "@playwright/test";
import { fixture, nextFrames, recordTileCrashes } from "./support/fixtures.ts";

/**
 * A new task from the Start Page's Send to its first snapshot, with the
 * create's answer held by the spec (`?ack=held`, and `&pending=1` for the
 * Send's own hooks, `window.__instantTaskSend`). Before the host answers, the
 * task's message box takes text only: the person types, tries the menus,
 * the controls and a pasted image, queues a follow-up and leaves more text
 * with the caret inside it, and nothing of that reaches a host or is stored
 * under the task. Then the answer, the task's first snapshot and the chat's
 * own arrive, and the follow-up goes out through the chat. In every frame
 * from Enter, the sidebar, the strip item, the tile slot, the message box and
 * its editor are painted and stay the same nodes, and every message bubble
 * is painted where it settles.
 */

let tileCrashes: readonly string[] = [];
test.beforeEach(({ page }) => {
  tileCrashes = recordTileCrashes(page);
});
test.afterEach(() => {
  expect(tileCrashes, "a tile crashed").toEqual([]);
});

/** The parts drawn from Enter that must stay the very node first drawn. */
const KEPT = {
  sidebar: '[data-testid="epic-sidebar-column"]',
  tabStripItem: '[data-testid^="tab-item-"]',
  tileSlot: '[data-testid="tile-surface-slot"]',
  box: "[data-chat-composer]",
  editor: "[data-chat-composer] [contenteditable=true]",
} as const;
type KeptPart = keyof typeof KEPT;

type Rect = readonly [number, number, number, number];

const PROMPT = "Inspect the project";
const BUBBLE = "[data-user-message-display]";
const FOLLOW_UP = "Then list open PRs";
const UNSENT = "And close stale ones";
/** Where the caret is left in `UNSENT`: this many characters from its end. */
const CARET_BACK = 5;

interface SendFrames {
  frames: number;
  readonly absent: Record<KeptPart, number[]>;
  readonly replaced: Record<KeptPart, number[]>;
  readonly firstSeen: Record<KeptPart, number | null>;
  /** Every painted message bubble, in order, per frame. */
  readonly bubbles: Rect[][];
  stopped: boolean;
}

// `window.__instantTaskSend` and `window.__newTaskRealScreen` are declared by
// `instant-task-send.spec.ts`, from the fixture's own types.
declare global {
  interface Window {
    __newTaskChat?: {
      readonly deliverChatSnapshot: () => void;
      readonly chatSends: () => readonly string[];
      readonly storeChatDraft: (text: string) => void;
    };
    __allHostCalls?: () => readonly string[];
    __hostReadsInFlight?: () => number;
    __sendToSnapshot?: SendFrames;
  }
}

async function openDraftWithText(page: Page, text: string, query: string) {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto(`${fixture("new-draft-shortcut")}?${query}`);
  const editor = page.locator(
    '[data-visible="true"] [data-testid="composer-editor"]',
  );
  await expect(editor).toBeVisible();
  await editor.click();
  await page.keyboard.type(text);
  await expect(page.getByRole("button", { name: "Send" })).toBeEnabled();
  return editor;
}

/**
 * From the keydown of Enter, a record per frame, sampled as it is painted:
 * after the frame's resize observers, the last of them created in the frame.
 */
async function recordFromEnter(page: Page): Promise<void> {
  await page.evaluate((selectors) => {
    const names = Object.keys(selectors) as KeptPart[];
    const perPart = <T>(value: () => T): Record<KeptPart, T> =>
      Object.fromEntries(names.map((name) => [name, value()])) as Record<
        KeptPart,
        T
      >;
    const record: SendFrames = {
      frames: 0,
      absent: perPart(() => []),
      replaced: perPart(() => []),
      firstSeen: perPart(() => null),
      bubbles: [],
      stopped: false,
    };
    window.__sendToSnapshot = record;
    const first = new Map<KeptPart, Element>();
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
    const sample = (): void => {
      record.frames += 1;
      for (const name of names) {
        const node = Array.from(
          document.querySelectorAll(selectors[name]),
        ).find(painted);
        const seen = first.get(name);
        if (node === undefined) record.absent[name].push(record.frames);
        else if (seen === undefined) {
          first.set(name, node);
          record.firstSeen[name] = record.frames;
        } else if (seen !== node) record.replaced[name].push(record.frames);
      }
      record.bubbles.push(
        Array.from(document.querySelectorAll("[data-user-message-display]"))
          .filter(painted)
          .map((bubble) => {
            const { x, y, width, height } = bubble.getBoundingClientRect();
            return [x, y, width, height] as const;
          }),
      );
    };
    const tick = (): void => {
      if (record.stopped) return;
      const observer = new ResizeObserver(() => {
        observer.disconnect();
        sample();
      });
      observer.observe(document.documentElement);
      requestAnimationFrame(tick);
    };
    document.addEventListener(
      "keydown",
      (event) => {
        if (event.key === "Enter") requestAnimationFrame(tick);
      },
      { once: true, capture: true },
    );
  }, KEPT);
}

async function stopRecording(page: Page): Promise<SendFrames> {
  return page.evaluate(() => {
    const record = window.__sendToSnapshot;
    if (record === undefined) throw new Error("the record never started");
    record.stopped = true;
    return record;
  });
}

async function pressSend(page: Page, editor: Locator) {
  await editor.click();
  await page.keyboard.press("Enter");
  await expect
    .poll(() => page.evaluate(() => window.__newTaskRealScreen?.created()))
    .not.toBeNull();
  const reservation = await page.evaluate(
    () => window.__instantTaskSend?.reservation() ?? null,
  );
  if (reservation === null) throw new Error("expected the Send's reservation");
  return reservation;
}

/** Ownership claims the window has made for a task's tab and epic. */
function claimsForTask(
  page: Page,
  task: { readonly tabId: string; readonly epicId: string },
): Promise<number> {
  return page.evaluate(
    (ids) => window.__newTaskRealScreen?.claimsFor(ids.tabId, ids.epicId) ?? -1,
    task,
  );
}

/** Answers the create and, once the task's tab claims it, opens its session. */
async function acknowledge(
  page: Page,
  task: { readonly tabId: string; readonly epicId: string },
): Promise<void> {
  await page.evaluate(() => window.__newTaskRealScreen?.acknowledge());
  await expect.poll(() => claimsForTask(page, task)).toBe(1);
  await page.evaluate(() => window.__newTaskRealScreen?.grantOwnership());
  await expect(page.getByTestId("epic-shell")).toHaveAttribute(
    "data-session-ready",
    "true",
  );
}

/** How many of each request and stream the app has made so far. */
async function hostCalls(page: Page): Promise<Record<string, number>> {
  const calls = await page.evaluate(() => window.__allHostCalls?.() ?? []);
  const tally: Record<string, number> = {};
  for (const call of calls) tally[call] = (tally[call] ?? 0) + 1;
  return tally;
}

/** {@link hostCalls} once every read the app started has finished. */
async function settledHostCalls(page: Page): Promise<Record<string, number>> {
  await expect
    .poll(() => page.evaluate(() => window.__hostReadsInFlight?.() ?? -1))
    .toBe(0);
  return hostCalls(page);
}

/** The calls in `after` beyond those in `before`. */
function callsSince(
  before: Record<string, number>,
  after: Record<string, number>,
): Record<string, number> {
  return Object.fromEntries(
    Object.entries(after)
      .map(([call, count]) => [call, count - (before[call] ?? 0)] as const)
      .filter(([, count]) => count > 0),
  );
}

/** The stored chat drafts (composer rows), as stored. */
async function storedComposerRows(page: Page): Promise<string> {
  return page.evaluate(() => {
    const key = Object.keys(window.localStorage).find((candidate) =>
      candidate.endsWith(":composer-drafts-by-task"),
    );
    return key === undefined ? "" : (window.localStorage.getItem(key) ?? "");
  });
}

/** The ids among `ids` a stored chat draft names. */
async function composerRowsNaming(
  page: Page,
  ids: readonly string[],
): Promise<readonly string[]> {
  const rows = await storedComposerRows(page);
  return ids.filter((id) => rows.includes(id));
}

/** The task's message box, as the person sees it. */
function taskBox(page: Page): Locator {
  return page
    .locator("[data-chat-composer] [contenteditable=true]")
    .filter({ visible: true });
}

/** Characters of the box's text before the caret. */
async function caretOffset(box: Locator): Promise<number | null> {
  return box.evaluate((editor) => {
    const selection = window.getSelection();
    if (selection === null || selection.rangeCount === 0) return null;
    const range = selection.getRangeAt(0);
    const before = document.createRange();
    before.setStart(editor, 0);
    before.setEnd(range.endContainer, range.endOffset);
    return before.toString().length;
  });
}

/** A paste of one PNG into the box's editor, as the clipboard hands it over. */
async function pasteImage(box: Locator): Promise<void> {
  await box.evaluate((editor) => {
    const transfer = new DataTransfer();
    transfer.items.add(
      new File([new Uint8Array([137, 80, 78, 71])], "shot.png", {
        type: "image/png",
      }),
    );
    editor.dispatchEvent(
      new ClipboardEvent("paste", {
        clipboardData: transfer,
        bubbles: true,
        cancelable: true,
      }),
    );
  });
}

/** Presses every control of the box other than its editor where it is drawn. */
async function pressEveryControl(page: Page): Promise<number> {
  const controls = await page
    .locator("[data-chat-composer] button")
    .filter({ visible: true })
    .evaluateAll((buttons) =>
      buttons.map((button) => {
        const { x, y, width, height } = button.getBoundingClientRect();
        return { x: x + width / 2, y: y + height / 2 };
      }),
    );
  for (const point of controls) {
    await page.mouse.click(point.x, point.y);
    await nextFrames(page, 3);
  }
  return controls.length;
}

test("a new task's box takes text only before the host answers, nothing it does reaches a host, and its screen holds still from Enter until its queued message goes out", async ({
  page,
}) => {
  const draft = await openDraftWithText(page, PROMPT, "ack=held&pending=1");
  await recordFromEnter(page);
  const atPress = await settledHostCalls(page);
  const reservation = await pressSend(page, draft);
  expect(reservation.state).toBe("reserved");
  const ids = [reservation.epicId, reservation.chatId, reservation.tabId];
  const box = taskBox(page);
  await expect(box).toBeFocused();

  // Every control is drawn and does nothing; `@` and `/` stay characters.
  expect(await pressEveryControl(page)).toBeGreaterThan(0);
  await expect(page.locator('[role="dialog"], [role="menu"]')).toHaveCount(0);
  await box.click();
  await page.keyboard.press("End");
  await page.keyboard.type(`${FOLLOW_UP} @`);
  await nextFrames(page, 5);
  await expect(page.locator('[role="listbox"]')).toHaveCount(0);
  await page.keyboard.type("/");
  await nextFrames(page, 5);
  await expect(page.locator('[role="listbox"]')).toHaveCount(0);
  for (let index = 0; index < 3; index += 1)
    await page.keyboard.press("Backspace");
  // An image is refused, with nothing inserted.
  await pasteImage(box);
  await nextFrames(page, 5);
  await expect(
    page.locator("[data-chat-composer] [data-composer-image-attachment]"),
  ).toHaveCount(0);
  await expect(box).toHaveText(FOLLOW_UP);
  // Enter queues it behind the first message.
  await page.keyboard.press("Enter");
  await expect(page.locator(BUBBLE)).toHaveCount(2);
  await expect(page.locator(BUBBLE).nth(1)).toContainText(FOLLOW_UP);
  await expect(box).toHaveText("");
  await page.keyboard.type(UNSENT);
  for (let index = 0; index < CARET_BACK; index += 1)
    await page.keyboard.press("ArrowLeft");
  await nextFrames(page, 10);

  // Nothing the box did went to a host, and nothing is stored under the task.
  // From the press, the host has heard the create and nothing else.
  expect(callsSince(atPress, await hostCalls(page))).toEqual({
    "epic.create": 1,
  });
  expect(
    await page.evaluate(
      (names) => window.__instantTaskSend?.methodsFor(names) ?? [],
      ids,
    ),
  ).toEqual(["epic.create"]);
  expect(await composerRowsNaming(page, ids)).toEqual([]);
  expect(await claimsForTask(page, reservation)).toBe(0);

  await acknowledge(page, reservation);
  await nextFrames(page, 5);
  await page.evaluate(() => window.__newTaskRealScreen?.deliverSnapshot());
  await expect(page.getByTestId("task-panel-bot-row")).toContainText(
    "Inspect project",
  );
  await page.evaluate(() => window.__newTaskChat?.deliverChatSnapshot());
  // The follow-up goes out through the chat, after the first message.
  await expect
    .poll(() => page.evaluate(() => window.__newTaskChat?.chatSends() ?? []))
    .toEqual([PROMPT, FOLLOW_UP]);
  await nextFrames(page, 10);

  // The text left in the box is the chat's draft now, in the same box, with
  // the caret where the person left it.
  await expect(box).toHaveText(UNSENT);
  await expect(box).toBeFocused();
  expect(await caretOffset(box)).toBe(UNSENT.length - CARET_BACK);
  await expect
    .poll(() => composerRowsNaming(page, [reservation.chatId]))
    .toEqual([reservation.chatId]);

  const record = await stopRecording(page);
  for (const name of Object.keys(KEPT) as KeptPart[]) {
    expect(record.firstSeen[name], `${name} first painted`).toBe(1);
    expect(record.absent[name], `${name} not painted in frames`).toEqual([]);
    expect(record.replaced[name], `${name} replaced in frames`).toEqual([]);
  }
  // One bubble for the first message from the first frame, one more from the
  // frame the queued message is drawn in, never another copy, and each where
  // it settles, to the pixel.
  const counts = record.bubbles.map((frame) => frame.length);
  const queuedFrom = counts.indexOf(2);
  expect(queuedFrom).toBeGreaterThan(0);
  expect(counts).toEqual(
    counts.map((_, index) => (index < queuedFrom ? 1 : 2)),
  );
  const settled = record.bubbles[record.bubbles.length - 1];
  record.bubbles.forEach((frame, index) => {
    frame.forEach((rect, bubble) => {
      const drift = Math.max(
        ...rect.map((value, side) => Math.abs(value - settled[bubble][side])),
      );
      expect(
        drift,
        `bubble ${String(bubble + 1)} moved in frame ${String(index + 1)}`,
      ).toBeLessThanOrEqual(1);
    });
  });
});

test("the answer keeps a draft the chat already holds, with the box's text below it, written once", async ({
  page,
}) => {
  const draft = await openDraftWithText(page, PROMPT, "ack=held&pending=1");
  const reservation = await pressSend(page, draft);
  const box = taskBox(page);
  await expect(box).toBeFocused();
  await page.keyboard.type(UNSENT);
  await nextFrames(page, 5);
  await page.evaluate(() =>
    window.__newTaskChat?.storeChatDraft("Earlier note"),
  );

  await acknowledge(page, reservation);
  await nextFrames(page, 10);

  await expect(box).toHaveText(`Earlier note${UNSENT}`);
  const rows = await storedComposerRows(page);
  expect(rows.split("Earlier note").length - 1).toBe(1);
  expect(rows.split(UNSENT).length - 1).toBe(1);
});

test("a quit before the host answers leaves no chat draft stored under the task", async ({
  page,
}) => {
  const draft = await openDraftWithText(page, PROMPT, "ack=held&pending=1");
  const reservation = await pressSend(page, draft);
  const box = taskBox(page);
  await expect(box).toBeFocused();
  await page.keyboard.type(UNSENT);
  await nextFrames(page, 5);

  await page.reload();
  await expect(
    page.locator('[data-visible="true"] [data-testid="composer-editor"]'),
  ).toBeVisible();

  expect(
    await composerRowsNaming(page, [
      reservation.epicId,
      reservation.chatId,
      reservation.tabId,
    ]),
  ).toEqual([]);
});

test("a task's first snapshot that holds an artifact lists it in the frame it lands, while the first message is still on its way", async ({
  page,
}) => {
  const draft = await openDraftWithText(
    page,
    PROMPT,
    "ack=held&pending=1&artifact=1",
  );
  const reservation = await pressSend(page, draft);
  await expect(page.getByTestId("epic-artifact-sidebar-empty")).toBeVisible();
  await acknowledge(page, reservation);
  await nextFrames(page, 5);

  // Sampled in the frame the snapshot is painted in.
  const landed = await page.evaluate(
    () =>
      new Promise<{ readonly row: boolean; readonly empty: boolean }>(
        (resolve) => {
          window.__newTaskRealScreen?.deliverSnapshot();
          requestAnimationFrame(() => {
            const observer = new ResizeObserver(() => {
              observer.disconnect();
              resolve({
                row:
                  document.querySelector(
                    '[data-testid="epic-sidebar-item-new-task-artifact"]',
                  ) !== null,
                empty:
                  document.querySelector(
                    '[data-testid="epic-artifact-sidebar-empty"]',
                  ) !== null,
              });
            });
            observer.observe(document.documentElement);
          });
        },
      ),
  );
  expect(landed).toEqual({ row: true, empty: false });
});
