import { expect, test, type Page } from "@playwright/test";
import { fixture, nextFrames, recordTileCrashes } from "./support/fixtures.ts";

/**
 * A new task from the Start Page's Send to its first snapshot, with the
 * create's answer held by the spec (`?ack=held`, and `&pending=1` for the
 * Send's own hooks, `window.__instantTaskSend`). Before the host answers,
 * the person types in the task's message box, starts a mention and queues a
 * follow-up; then the answer and the task's first snapshot arrive. In every
 * frame from Enter, the sidebar, the strip item, the tile slot, the message
 * box and its editor are drawn and stay the same nodes, and the first
 * message's bubble is drawn where it was. Before the answer, no request or
 * stream names the task except its create, and no chat draft is stored under
 * it.
 */

/** The parts drawn from Enter that must stay the very node first drawn. */
const KEPT = {
  sidebar: '[data-testid="epic-sidebar-column"]',
  tabStripItem: '[data-testid^="tab-item-"]',
  tileSlot: '[data-testid="tile-surface-slot"]',
  box: "[data-chat-composer]",
  editor: "[data-chat-composer] [contenteditable=true]",
} as const;
type KeptPart = keyof typeof KEPT;

let tileCrashes: readonly string[] = [];
test.beforeEach(({ page }) => {
  tileCrashes = recordTileCrashes(page);
});
test.afterEach(() => {
  expect(tileCrashes, "a tile crashed").toEqual([]);
});

const BUBBLE = "[data-user-message-display]";
const FOLLOW_UP = "Then list open PRs";
const UNSENT = "And close stale ones";

interface SendFrames {
  frames: number;
  readonly absent: Record<KeptPart, number[]>;
  readonly replaced: Record<KeptPart, number[]>;
  readonly firstSeen: Record<KeptPart, number | null>;
  /** Where the first message's bubble is painted, `null` when it is not. */
  readonly bubbleRects: Array<readonly [number, number] | null>;
  /** How many message bubbles are painted. */
  readonly bubbleCounts: number[];
  stopped: boolean;
}

// `window.__instantTaskSend` and `window.__newTaskRealScreen` are declared by
// `instant-task-send.spec.ts`, from the fixture's own types.
declare global {
  interface Window {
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
      bubbleRects: [],
      bubbleCounts: [],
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
        const node = document.querySelector(selectors[name]);
        const seen = first.get(name);
        if (node === null) record.absent[name].push(record.frames);
        else if (seen === undefined) {
          first.set(name, node);
          record.firstSeen[name] = record.frames;
        } else if (seen !== node) record.replaced[name].push(record.frames);
      }
      const bubbles = Array.from(
        document.querySelectorAll("[data-user-message-display]"),
      ).filter(painted);
      const rect = bubbles.at(0)?.getBoundingClientRect();
      record.bubbleRects.push(rect === undefined ? null : [rect.x, rect.y]);
      record.bubbleCounts.push(bubbles.length);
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

async function reservedIds(page: Page) {
  const reservation = await page.evaluate(
    () => window.__instantTaskSend?.reservation() ?? null,
  );
  if (reservation === null) throw new Error("expected the Send's reservation");
  return reservation;
}

/** The ids among `ids` a stored chat draft (composer row) names. */
async function composerRowsNaming(
  page: Page,
  ids: readonly string[],
): Promise<readonly string[]> {
  return page.evaluate((names) => {
    const key = Object.keys(window.localStorage).find((candidate) =>
      candidate.endsWith(":composer-drafts-by-task"),
    );
    const rows =
      key === undefined ? "" : (window.localStorage.getItem(key) ?? "");
    return names.filter((id) => rows.includes(id));
  }, ids);
}

/** The task's message box, as the person sees it. */
function taskBox(page: Page) {
  return page
    .locator("[data-chat-composer] [contenteditable=true]")
    .filter({ visible: true });
}

test("a new task's message box takes typing, a mention and a queued message before the host answers, and its screen holds still from Enter through the first snapshot", async ({
  page,
}) => {
  const draft = await openDraftWithText(
    page,
    "Inspect the project",
    "ack=held&pending=1",
  );
  await recordFromEnter(page);
  await draft.click();
  await page.keyboard.press("Enter");
  await expect
    .poll(() => page.evaluate(() => window.__newTaskRealScreen?.created()))
    .not.toBeNull();
  const reservation = await reservedIds(page);
  expect(reservation.state).toBe("reserved");
  const ids = [reservation.epicId, reservation.chatId, reservation.tabId];

  // Typed before the answer: a mention starts and is taken back, a message is
  // queued behind the first one, and more is left in the box.
  const box = taskBox(page);
  await expect(box).toBeFocused();
  await page.keyboard.type(FOLLOW_UP);
  await page.keyboard.type(" @");
  await nextFrames(page, 10);
  await page.keyboard.press("Backspace");
  await page.keyboard.press("Backspace");
  await page.keyboard.press("Enter");
  await expect(page.locator(BUBBLE)).toHaveCount(2);
  await expect(page.locator(BUBBLE).nth(1)).toContainText(FOLLOW_UP);
  await expect(box).toHaveText("");
  await page.keyboard.type(UNSENT);
  await nextFrames(page, 5);

  // Nothing but the create has named the task to the host, and no chat draft
  // is stored under it.
  expect(
    await page.evaluate(
      (names) => window.__instantTaskSend?.methodsFor(names) ?? [],
      ids,
    ),
  ).toEqual(["epic.create"]);
  expect(await composerRowsNaming(page, ids)).toEqual([]);

  await page.evaluate(() => window.__newTaskRealScreen?.acknowledge());
  await expect(page.getByTestId("epic-shell")).toHaveAttribute(
    "data-session-ready",
    "true",
  );
  await nextFrames(page, 5);
  await page.evaluate(() => window.__newTaskRealScreen?.deliverSnapshot());
  await expect(page.getByTestId("task-panel-bot-row")).toContainText(
    "Inspect project",
  );
  await nextFrames(page, 5);

  // The text left in the box is the chat's draft now, in the same box, with
  // the caret where the typing left it.
  await expect(box).toHaveText(UNSENT);
  await expect(box).toBeFocused();
  expect(
    await box.evaluate((editor) => {
      const selection = window.getSelection();
      if (selection === null || selection.rangeCount === 0) return null;
      const range = selection.getRangeAt(0);
      const before = document.createRange();
      before.setStart(editor, 0);
      before.setEnd(range.endContainer, range.endOffset);
      return before.toString().length;
    }),
  ).toBe(UNSENT.length);
  await expect
    .poll(() => composerRowsNaming(page, [reservation.chatId]))
    .toEqual([reservation.chatId]);
  await expect(page.locator(BUBBLE)).toHaveCount(2);

  const record = await stopRecording(page);
  for (const name of Object.keys(KEPT) as KeptPart[]) {
    expect(record.firstSeen[name], `${name} first drawn`).toBe(1);
    expect(record.absent[name], `${name} absent in frames`).toEqual([]);
    expect(record.replaced[name], `${name} replaced in frames`).toEqual([]);
  }
  // One bubble for the first message from the first frame, and one more
  // from the frame the queued message is drawn in, never another copy.
  const queuedFrom = record.bubbleCounts.indexOf(2);
  expect(queuedFrom).toBeGreaterThan(0);
  expect(record.bubbleCounts).toEqual(
    record.bubbleCounts.map((_, index) => (index < queuedFrom ? 1 : 2)),
  );
  // The first message's bubble is drawn from the first frame and never moves.
  const settled = record.bubbleRects[record.bubbleRects.length - 1];
  expect(settled).not.toBeNull();
  record.bubbleRects.forEach((rect, index) => {
    expect(rect, `bubble in frame ${String(index + 1)}`).not.toBeNull();
    if (rect === null || settled === null) return;
    expect(
      Math.max(Math.abs(rect[0] - settled[0]), Math.abs(rect[1] - settled[1])),
      `bubble moved in frame ${String(index + 1)}`,
    ).toBeLessThanOrEqual(1);
  });
});

test("a quit before the host answers leaves no chat draft stored under the task", async ({
  page,
}) => {
  const draft = await openDraftWithText(
    page,
    "Inspect the project",
    "ack=held&pending=1",
  );
  await draft.click();
  await page.keyboard.press("Enter");
  await expect
    .poll(() => page.evaluate(() => window.__newTaskRealScreen?.created()))
    .not.toBeNull();
  const reservation = await reservedIds(page);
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
    "Inspect the project",
    "ack=held&artifact=1",
  );
  await draft.click();
  await page.keyboard.press("Enter");
  await expect
    .poll(() => page.evaluate(() => window.__newTaskRealScreen?.created()))
    .not.toBeNull();
  await expect(page.getByTestId("epic-artifact-sidebar-empty")).toBeVisible();
  await page.evaluate(() => window.__newTaskRealScreen?.acknowledge());
  await expect(page.getByTestId("epic-shell")).toHaveAttribute(
    "data-session-ready",
    "true",
  );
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
