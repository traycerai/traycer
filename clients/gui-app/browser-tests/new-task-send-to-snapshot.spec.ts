import { expect, test, type Locator, type Page } from "@playwright/test";
import { fixture, nextFrames, recordTileCrashes } from "./support/fixtures.ts";
import { expectQueued } from "./support/message-queue.ts";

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
 * its editor are painted and stay the same nodes, every message bubble is
 * painted where it settles, and each follow-up is counted on the Message
 * queue's chip.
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
/** A message that starts like a command, queued as the person wrote it. */
const COMMAND_LIKE = "/review this";
/** The plain text of {@link pasteRich}'s clipboard. */
const PASTED = " and notes";
/** A draft the chat holds from elsewhere before the host answers. */
const EARLIER = "Earlier note";
/** Typed in a new task's box once the host has answered. */
const AFTER_THE_ANSWER = "Typed after the answer";
/** Where the caret is left in `UNSENT`: this many characters from its end. */
const CARET_BACK = 5;

interface SendFrames {
  frames: number;
  readonly absent: Record<KeptPart, number[]>;
  readonly replaced: Record<KeptPart, number[]>;
  readonly firstSeen: Record<KeptPart, number | null>;
  /** Every painted message bubble, in order, per frame. */
  readonly bubbles: Rect[][];
  /** The count painted on the Message queue's chip, per frame; 0 with no chip. */
  readonly queued: number[];
  /** How the box's Stop button is painted, per frame; null when it is not. */
  readonly stopButton: Array<string | null>;
  stopped: boolean;
}

interface ReservedChat {
  readonly epicId: string;
  readonly chatId: string;
  readonly tabId: string;
}

// `window.__instantTaskSend` and `window.__newTaskRealScreen` are declared by
// `instant-task-send.spec.ts`, from the fixture's own types.
declare global {
  interface Window {
    __newTaskChat?: {
      readonly deliverChatSnapshot: () => void;
      readonly deliverRunningChat: () => void;
      readonly deliverWorkingChat: (name: string, exchanges: number) => void;
      readonly transport: () => readonly string[];
      readonly storeChatDraft: (text: string) => void;
      readonly storedComposerRows: (address: ReservedChat) => Promise<{
        row: string | null;
        other: string[];
      }>;
      readonly deliverBotRecord: () => void;
      readonly deliverChatReply: (text: string) => void;
      readonly deliverFollowUpQueued: () => void;
      readonly deliverFollowUpStarted: () => void;
    };
    __heldAccountStorageLock?: { readonly release: () => void };
    __sendToSnapshot?: SendFrames;
    __openedSinceWatch?: string[];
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
      queued: [],
      stopButton: [],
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
      const chip = Array.from(
        document.querySelectorAll('[data-testid="chat-dock-chip-queue"]'),
      ).find(painted);
      const label = chip?.getAttribute("aria-label") ?? "";
      record.queued.push(Number(/(\d+) messages?/.exec(label)?.[1] ?? 0));
      const stop = Array.from(
        document.querySelectorAll(
          '[data-chat-composer] [data-testid="chat-stop-button"]',
        ),
      ).find(painted);
      if (stop === undefined) record.stopButton.push(null);
      else {
        const { x, y, width, height } = stop.getBoundingClientRect();
        const style = getComputedStyle(stop);
        record.stopButton.push(
          [
            x,
            y,
            width,
            height,
            style.opacity,
            style.backgroundColor,
            style.color,
          ].join(" "),
        );
      }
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
  await openClaimedSession(page, task);
}

async function openClaimedSession(
  page: Page,
  task: { readonly tabId: string; readonly epicId: string },
) {
  await expect.poll(() => claimsForTask(page, task)).toBe(1);
  await page.evaluate(() => window.__newTaskRealScreen?.grantOwnership());
  await expect(page.getByTestId("epic-shell")).toHaveAttribute(
    "data-session-ready",
    "true",
  );
}

/** Holds the real account-storage Web Lock, as another browser tab can. */
async function holdAccountStorageLock(page: Page): Promise<void> {
  await page.evaluate(() => {
    const ready = Promise.withResolvers<void>();
    const held = Promise.withResolvers<void>();
    void navigator.locks.request("traycer-account-retirement", () => {
      window.__heldAccountStorageLock = { release: held.resolve };
      ready.resolve();
      return held.promise;
    });
    return ready.promise;
  });
}

async function waitForWriters(page: Page, count: number) {
  await page.waitForFunction(async (n) => {
    const { pending = [] } = await navigator.locks.query();
    return (
      pending.filter((lock) => lock.name === "traycer-account-retirement")
        .length >= n
    );
  }, count);
}

/** No second copy under a different owner, address, or the retired root. */
async function storedComposerRow(
  page: Page,
  reservation: ReservedChat,
): Promise<string | null> {
  const { row, other } = await page.evaluate((address) => {
    const chat = window.__newTaskChat;
    if (!chat) throw new Error("Missing new task chat fixture");
    return chat.storedComposerRows(address);
  }, reservation);
  const stray = other.join("\n");
  for (const marker of [
    reservation.epicId,
    reservation.chatId,
    reservation.tabId,
    EARLIER,
    UNSENT,
    AFTER_THE_ANSWER,
  ]) {
    expect(stray).not.toContain(marker);
  }
  return row;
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

/**
 * A paste into the box's editor of what copying from another message box and
 * from a file manager puts on the clipboard at once: the composer's own
 * content with a file chip in it (as data and as HTML), a file's address, and
 * plain text.
 */
async function pasteRich(box: Locator): Promise<void> {
  await box.evaluate((editor, plain) => {
    const payload = JSON.stringify({
      schema: "traycer.composer-content",
      version: 1,
      content: {
        type: "doc",
        content: [
          {
            type: "paragraph",
            content: [
              {
                type: "fileAttachment",
                attrs: {
                  id: "pasted-file",
                  hash: "0".repeat(64),
                  fileName: "notes.txt",
                  mediaType: "text/plain",
                  size: 3,
                  uploadState: null,
                },
              },
              { type: "text", text: plain },
            ],
          },
        ],
      },
    });
    const attr = payload.replace(/&/g, "&amp;").replace(/"/g, "&quot;");
    const transfer = new DataTransfer();
    transfer.setData("application/x-traycer-composer+json", payload);
    transfer.setData(
      "text/html",
      `<div data-traycer-composer-content="${attr}"></div><div>${plain}</div>`,
    );
    transfer.setData("text/uri-list", "file:///home/fixture/project/README.md");
    transfer.setData("text/plain", plain);
    editor.dispatchEvent(
      new ClipboardEvent("paste", {
        clipboardData: transfer,
        bubbles: true,
        cancelable: true,
      }),
    );
  }, PASTED);
}

/** The new task's chat transport so far, in order. */
function chatTransport(page: Page): Promise<readonly string[]> {
  return page.evaluate(() => window.__newTaskChat?.transport() ?? []);
}

async function enterFollowUpUnderCreateLock(
  page: Page,
  query: string,
): Promise<ReservedChat> {
  const draft = await openDraftWithText(page, PROMPT, query);
  const reservation = await pressSend(page, draft);
  const box = taskBox(page);
  await box.click();
  await page.keyboard.type(FOLLOW_UP);

  // The answer moves the text into the chat's draft before Enter can queue it.
  await holdAccountStorageLock(page);
  await page.evaluate(() => window.__newTaskRealScreen?.acknowledge());
  await waitForWriters(page, 1);
  await page.keyboard.press("Enter");
  await waitForWriters(page, 2);
  await expect(box).toHaveText(FOLLOW_UP);
  await page.evaluate(() => window.__heldAccountStorageLock?.release());
  return reservation;
}

/**
 * From now on, every dialog, menu and listbox put on the page, even one taken
 * away again in the same frame.
 */
async function watchForOpened(page: Page): Promise<void> {
  await page.evaluate(() => {
    const opened: string[] = [];
    window.__openedSinceWatch = opened;
    const selector = '[role="dialog"], [role="menu"], [role="listbox"]';
    // A popup counts once it is open: one mounted closed, or inside something
    // hidden or closed, does not, and opening it by changing those attributes
    // does.
    const isOpen = (element: Element): boolean =>
      element.closest(
        '[hidden], [data-state="closed"], [aria-hidden="true"]',
      ) === null;
    const note = (root: Node): void => {
      if (!(root instanceof Element)) return;
      const hits = root.matches(selector)
        ? [root, ...root.querySelectorAll(selector)]
        : Array.from(root.querySelectorAll(selector));
      for (const hit of hits)
        if (isOpen(hit))
          opened.push(
            `${String(hit.getAttribute("role"))}: ${hit.textContent.slice(0, 40)}`,
          );
    };
    new MutationObserver((records) => {
      for (const record of records) {
        if (record.type === "attributes") note(record.target);
        else record.addedNodes.forEach(note);
      }
    }).observe(document.body, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ["hidden", "data-state", "aria-hidden"],
    });
  });
}

/** Presses the controls that stay passive until the task opens. */
async function pressEveryControl(page: Page): Promise<number> {
  const controls = await page
    .locator("[data-chat-composer] button:not([data-stop-turn])")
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
  // Keep this painted-frame claim independent of the task entrance motion.
  await page.emulateMedia({ reducedMotion: "reduce" });
  const draft = await openDraftWithText(page, PROMPT, "ack=held&pending=1");
  await recordFromEnter(page);
  const reservation = await pressSend(page, draft);
  expect(reservation.state).toBe("reserved");
  const ids = [reservation.epicId, reservation.chatId, reservation.tabId];
  const box = taskBox(page);
  await expect(box).toBeFocused();

  // Apart from Stop, the controls ignore clicks and shortcuts, and
  // `@`, `/` and `$` stay characters: nothing opens, not even for a frame.
  await watchForOpened(page);
  expect(await pressEveryControl(page)).toBeGreaterThan(0);
  await box.click();
  for (const chord of ["Control+Alt+KeyM", "Alt+Shift+KeyM"]) {
    await page.keyboard.press(chord);
    await nextFrames(page, 5);
  }
  await expect(box).toBeFocused();
  // Only Stop can take focus from the editor.
  for (const key of ["Tab", "Shift+Tab"]) {
    await page.keyboard.press(key);
    expect(
      await page.evaluate(() => {
        const focused = document.activeElement;
        if (focused === null) return false;
        return (
          focused.closest("[data-chat-composer]") !== null &&
          focused.closest("[data-composer-editor], [data-stop-turn]") === null
        );
      }),
      `${key} focused a control of the box`,
    ).toBe(false);
    await box.click();
  }
  await page.keyboard.press("End");
  await page.keyboard.type(`${FOLLOW_UP} @`);
  for (const key of ["/", "$"]) {
    await nextFrames(page, 5);
    await page.keyboard.type(key);
  }
  await nextFrames(page, 5);
  await expect(box).toHaveText(`${FOLLOW_UP} @/$`);
  for (let index = 0; index < 4; index += 1)
    await page.keyboard.press("Backspace");
  // A paste puts in its plain text only: no image, no file chip, no path.
  await pasteImage(box);
  await nextFrames(page, 5);
  await expect(box).toHaveText(FOLLOW_UP);
  await pasteRich(box);
  await nextFrames(page, 5);
  await expect(box).toHaveText(`${FOLLOW_UP}${PASTED}`);
  await expect(box.locator('[contenteditable="false"]')).toHaveCount(0);
  for (let index = 0; index < PASTED.length; index += 1)
    await page.keyboard.press("Backspace");
  await expect(box).toHaveText(FOLLOW_UP);
  // Enter queues it behind the first message, and a message that starts like
  // a command is queued as written.
  await page.keyboard.press("Enter");
  await expectQueued(page, 1);
  await expect(box).toHaveText("");
  await page.keyboard.type(COMMAND_LIKE);
  await page.keyboard.press("Enter");
  await expectQueued(page, 2);
  await expect(page.locator(BUBBLE)).toHaveCount(1);
  await expect(box).toHaveText("");
  await page.keyboard.type(UNSENT);
  for (let index = 0; index < CARET_BACK; index += 1)
    await page.keyboard.press("ArrowLeft");
  await nextFrames(page, 10);

  // Nothing names the task to a host but its create, nothing is stored under
  // it, no window has claimed it, and its chat has no transport yet.
  expect(
    await page.evaluate(
      (names) => window.__instantTaskSend?.methodsFor(names) ?? [],
      ids,
    ),
  ).toEqual(["epic.create"]);
  expect(await storedComposerRow(page, reservation)).toBeNull();
  expect(await claimsForTask(page, reservation)).toBe(0);
  expect(await chatTransport(page)).toEqual([]);
  expect(
    await page.evaluate(() => window.__openedSinceWatch),
    "opened before the host answered",
  ).toEqual([]);

  await acknowledge(page, reservation);
  await nextFrames(page, 5);
  await page.evaluate(() => window.__newTaskRealScreen?.deliverSnapshot());
  await expect(page.getByTestId("task-panel-bot-row")).toContainText(
    "Inspect project",
  );
  await page.evaluate(() => window.__newTaskChat?.deliverChatSnapshot());
  // The chat's stream opens once; the first message and then the queued ones
  // go out through it, in order, once its snapshot is in.
  await expect
    .poll(() => chatTransport(page))
    .toEqual([
      "stream:chat.subscribe",
      "chat.snapshot",
      `chat.send ${PROMPT}`,
      `chat.send ${FOLLOW_UP}`,
      `chat.send ${COMMAND_LIKE}`,
    ]);
  await nextFrames(page, 10);

  // The text left in the box is the chat's draft now, in the same box, with
  // the caret where the person left it.
  await expect(box).toHaveText(UNSENT);
  await expect(box).toBeFocused();
  expect(await caretOffset(box)).toBe(UNSENT.length - CARET_BACK);
  await expect
    .poll(() => storedComposerRow(page, reservation))
    .toContain(UNSENT);

  const record = await stopRecording(page);
  for (const name of Object.keys(KEPT) as KeptPart[]) {
    expect(record.firstSeen[name], `${name} first painted`).toBe(1);
    expect(record.absent[name], `${name} not painted in frames`).toEqual([]);
    expect(record.replaced[name], `${name} replaced in frames`).toEqual([]);
  }
  // One bubble for the first message in every frame, where it settles to the
  // pixel, and each follow-up counted on the queue's chip from the frame it is
  // queued in.
  expect(new Set(record.bubbles.map((frame) => frame.length))).toEqual(
    new Set([1]),
  );
  const counts = record.queued;
  expect(counts[0]).toBe(0);
  expect(counts.at(-1)).toBe(2);
  expect(counts).toEqual(counts.toSorted((a, b) => a - b));
  // Stop is drawn as for a running turn from the first frame and is painted
  // the same in every frame, whether or not the chat can act yet.
  const stopSettled = record.stopButton[record.stopButton.length - 1];
  expect(stopSettled).not.toBeNull();
  expect(
    record.stopButton.flatMap((look, index) =>
      look === stopSettled
        ? []
        : [`frame ${String(index + 1)}: ${String(look)}`],
    ),
    `Stop painted as ${String(stopSettled)} at the end`,
  ).toEqual([]);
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

test("Enter after Stop queues behind the opening turn across live takeover", async ({
  page,
}) => {
  const draft = await openDraftWithText(
    page,
    PROMPT,
    "ack=held&pending=1&started=1",
  );
  const reservation = await pressSend(page, draft);
  const box = taskBox(page);
  const stop = page.getByTestId("chat-stop-button").filter({ visible: true });
  await stop.click();
  await expect(stop).toHaveAccessibleName("Stopping");
  for (const [index, text] of [FOLLOW_UP, COMMAND_LIKE].entries()) {
    await box.click();
    await page.keyboard.type(text);
    await page.keyboard.press("Enter");
    await expectQueued(page, index + 1);
    await expect(box).toHaveText("");
    await expect(stop).toBeDisabled();
  }
  expect(await chatTransport(page)).toEqual([]);
  await acknowledge(page, reservation);
  await page.evaluate(() => window.__newTaskRealScreen?.deliverSnapshot());
  await expect(page.getByTestId("task-panel-bot-row")).toContainText(
    "Inspect project",
  );
  await page.evaluate(() => window.__newTaskChat?.deliverRunningChat());
  const stopping = [
    "stream:chat.subscribe",
    "chat.running",
    "chat.stop turn-1",
  ];
  await expect.poll(() => chatTransport(page)).toEqual(stopping);
  await expectQueued(page, 2);
  await expect(box).toHaveText("");
  await page.evaluate(() => window.__newTaskChat?.deliverChatSnapshot());
  await expect
    .poll(() => chatTransport(page))
    .toEqual([
      ...stopping,
      "chat.snapshot",
      `chat.send ${FOLLOW_UP}`,
      `chat.send ${COMMAND_LIKE}`,
    ]);
  await expect(box).toHaveText("");
});

for (const storedFirst of [false, true]) {
  test(`a draft another window stores for the chat ${storedFirst ? "before the first keystroke" : "after the box is typed in"} stays out of the box until the answer, which keeps it above the box's text, each once, with the caret where it was`, async ({
    page,
  }) => {
    const draft = await openDraftWithText(page, PROMPT, "ack=held&pending=1");
    const reservation = await pressSend(page, draft);
    const box = taskBox(page);
    await expect(box).toBeFocused();
    const storeEarlier = () =>
      page.evaluate(
        (text) => window.__newTaskChat?.storeChatDraft(text),
        EARLIER,
      );
    if (storedFirst) await storeEarlier();
    await page.keyboard.type(UNSENT);
    for (let index = 0; index < CARET_BACK; index += 1)
      await page.keyboard.press("ArrowLeft");
    if (!storedFirst) await storeEarlier();
    await nextFrames(page, 5);
    await expect(box).toHaveText(UNSENT);
    const before = await storedComposerRow(page, reservation);
    expect(before).toContain(EARLIER);
    expect(before).not.toContain(UNSENT);

    await acknowledge(page, reservation);
    await nextFrames(page, 10);

    // The caret stays where the person left it, below what the chat held.
    await expect(box).toHaveText(`${EARLIER}${UNSENT}`);
    await expect(box).toBeFocused();
    expect(await caretOffset(box)).toBe(
      EARLIER.length + UNSENT.length - CARET_BACK,
    );
    const rows = await storedComposerRow(page, reservation);
    if (rows === null) throw new Error("Missing saved follow-up");
    expect(rows.split(EARLIER).length - 1).toBe(1);
    expect(rows.indexOf(EARLIER)).toBeLessThan(rows.indexOf(UNSENT));
    expect(rows.split(UNSENT).length - 1).toBe(1);
  });
}

test("a draft the chat holds when its box is drawn stays out of the box until the answer, which shows it with nothing typed, Undo does not take it back, and the next keystroke adds to it", async ({
  page,
}) => {
  const draft = await openDraftWithText(
    page,
    PROMPT,
    `ack=held&pending=1&prior=${encodeURIComponent(EARLIER)}`,
  );
  const reservation = await pressSend(page, draft);
  const box = taskBox(page);
  await expect(box).toBeFocused();
  await nextFrames(page, 5);
  await expect(box).toHaveText("");

  await acknowledge(page, reservation);
  await nextFrames(page, 10);

  await expect(box).toHaveText(EARLIER);
  await expect(box).toBeFocused();
  // Showing the draft was no edit of the person's: Undo has nothing to undo.
  await page.keyboard.press("ControlOrMeta+z");
  await nextFrames(page, 3);
  await expect(box).toHaveText(EARLIER);
  await page.keyboard.type(" and more");
  await expect(box).toHaveText(`${EARLIER} and more`);
  await expect
    .poll(() => storedComposerRow(page, reservation))
    .toContain(`${EARLIER} and more`);
  const rows = await storedComposerRow(page, reservation);
  if (rows === null) throw new Error("Missing saved chat draft");
  expect(rows.split(EARLIER).length - 1).toBe(1);
});

test("a new task's box with no draft stored and nothing typed at the answer can undo what is typed after it", async ({
  page,
}) => {
  const draft = await openDraftWithText(page, PROMPT, "ack=held&pending=1");
  const reservation = await pressSend(page, draft);
  const box = taskBox(page);
  await expect(box).toBeFocused();

  await acknowledge(page, reservation);
  await nextFrames(page, 10);
  await expect(box).toHaveText("");
  await expect(box).toBeFocused();

  // The first keystroke stores the chat's first draft row.
  await page.keyboard.type(AFTER_THE_ANSWER);
  await expect
    .poll(() => storedComposerRow(page, reservation))
    .toContain(AFTER_THE_ANSWER);
  await page.keyboard.press("ControlOrMeta+z");
  await expect(box).toHaveText("");
});

/** Text a richer box would turn into a code block, lists, a link and marks. */
const TYPED_AS_IS = [
  "```ts",
  "```js const a = 1",
  "- a list item",
  "1. a numbered item",
  "see https://example.com/a and **bold** _it_ `code` ~~gone~~",
  // Shift+Enter between the lines: indentation and the blank line are kept.
  "    first\n\nsecond",
];

/** The box's lines as its paragraphs hold them, spaces and empty ones kept. */
function boxLines(box: Locator): Promise<string[]> {
  return box.evaluate((element) =>
    Array.from(element.querySelectorAll("p"), (line) => line.textContent),
  );
}

test("whatever is typed in a new task's box before the answer is queued and sent exactly as typed", async ({
  page,
}) => {
  const draft = await openDraftWithText(page, PROMPT, "ack=held&pending=1");
  const reservation = await pressSend(page, draft);
  const box = taskBox(page);
  await expect(box).toBeFocused();
  for (const [index, text] of TYPED_AS_IS.entries()) {
    for (const [line, typed] of text.split("\n").entries()) {
      if (line > 0) await page.keyboard.press("Shift+Enter");
      await page.keyboard.type(typed);
    }
    await nextFrames(page, 3);
    await expect.poll(() => boxLines(box)).toEqual(text.split("\n"));
    // Lines of text, and nothing else: no block, link or mark.
    await expect(box.locator("*:not(p):not(br)")).toHaveCount(0);
    await page.keyboard.press("Enter");
    await expectQueued(page, index + 1);
    await expect(box).toHaveText("");
  }

  await acknowledge(page, reservation);
  await page.evaluate(() => window.__newTaskRealScreen?.deliverSnapshot());
  await page.evaluate(() => window.__newTaskChat?.deliverChatSnapshot());
  await expect
    .poll(() => chatTransport(page))
    .toEqual([
      "stream:chat.subscribe",
      "chat.snapshot",
      `chat.send ${PROMPT}`,
      ...TYPED_AS_IS.map((text) => `chat.send ${text}`),
    ]);
});

test("a refused create returns text queued after Stop once", async ({
  page,
}) => {
  const draft = await openDraftWithText(page, PROMPT, "pending=1");
  await draft.press("Enter");
  await expect
    .poll(() =>
      page.evaluate(() => window.__newDraftShortcut?.createRequests()),
    )
    .toBe(1);
  const reservation = await page.evaluate(() =>
    window.__instantTaskSend?.reservation(),
  );
  if (!reservation) throw new Error("expected a task reservation");
  const box = taskBox(page);
  const stop = page.getByTestId("chat-stop-button");
  await stop.click();
  await expect(stop).toHaveAccessibleName("Stopping");
  await box.click();
  await page.keyboard.type(FOLLOW_UP);
  await page.keyboard.press("Enter");
  await expectQueued(page, 1);
  await expect(box).toHaveText("");
  await page.evaluate(() => window.__instantTaskSend?.failCreate());
  const restored = page.locator(
    `[data-surface-ref="draft:${reservation.draftId}"][data-visible="true"] [data-testid="composer-editor"]`,
  );
  await expect(restored).toContainText(PROMPT);
  await expect(restored).toContainText(FOLLOW_UP);
  expect((await restored.innerText()).split(FOLLOW_UP)).toHaveLength(2);
  expect(
    await page.evaluate(() => window.__newDraftShortcut?.createRequests()),
  ).toBe(1);
});

test.describe("on a phone", () => {
  test.use({
    viewport: { width: 390, height: 844 },
    hasTouch: true,
    isMobile: true,
  });

  test("confirming Stop still lets the phone queue a follow-up", async ({
    page,
  }) => {
    await page.goto(
      `${fixture("new-draft-shortcut")}?ack=held&pending=1&started=1`,
    );
    const editor = page.locator(
      '[data-visible="true"] [data-testid="composer-editor"]',
    );
    await editor.tap();
    await page.keyboard.type(PROMPT);
    await page.getByRole("button", { name: "Send" }).tap();
    const stop = page.getByTestId("chat-stop-button");
    await stop.tap();
    await page
      .getByRole("dialog")
      .getByRole("button", { name: "Stop", exact: true })
      .tap();
    await expect(stop).toHaveAccessibleName("Stopping");
    const box = taskBox(page);
    await box.tap();
    await page.keyboard.type(FOLLOW_UP);
    await page.getByRole("button", { name: "Queue", exact: true }).tap();
    await expectQueued(page, 1);
    await expect(box).toHaveText("");
    await expect(stop).toHaveAccessibleName("Stopping");
    expect(await chatTransport(page)).toEqual([]);
  });

  test("a new task's box queues from its Queue button before the answer, and its grabber and Expand do nothing", async ({
    page,
  }) => {
    await page.goto(`${fixture("new-draft-shortcut")}?ack=held&pending=1`);
    const editor = page.locator(
      '[data-visible="true"] [data-testid="composer-editor"]',
    );
    await expect(editor).toBeVisible();
    await editor.tap();
    await page.keyboard.type(PROMPT);
    await page.getByRole("button", { name: "Send" }).tap();
    await expect
      .poll(() => page.evaluate(() => window.__newTaskRealScreen?.created()))
      .not.toBeNull();
    const box = taskBox(page);
    await box.tap();
    await page.keyboard.type(FOLLOW_UP);

    // Pulling the card up, and its Expand, leave it where it is.
    const grabber = page.locator(
      "[data-chat-composer] [data-composer-grabber]",
    );
    const grab = await grabber.boundingBox();
    if (grab === null) throw new Error("expected the box's grabber");
    const x = grab.x + grab.width / 2;
    const y = grab.y + grab.height / 2;
    await page.mouse.move(x, y);
    await page.mouse.down();
    for (let step = 1; step <= 10; step += 1)
      await page.mouse.move(x, y - step * 30);
    await page.mouse.up();
    await page
      .locator("[data-chat-composer] button", { hasText: "Expand composer" })
      .dispatchEvent("click");
    await nextFrames(page, 10);
    await expect(
      page.locator("[data-chat-composer] [data-composer-expanded]"),
    ).toHaveCount(0);

    await page
      .locator("[data-chat-composer] [data-queues-follow-up] button")
      .tap();
    await expectQueued(page, 1);
    await expect(box).toHaveText("");
  });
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
  expect(await storedComposerRow(page, reservation)).toBeNull();

  await page.reload();
  await expect(
    page.locator('[data-visible="true"] [data-testid="composer-editor"]'),
  ).toBeVisible();

  expect(await storedComposerRow(page, reservation)).toBeNull();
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

test("Enter follows the unchanged draft when task creation takes the account lock first", async ({
  page,
}) => {
  const reservation = await enterFollowUpUnderCreateLock(
    page,
    "ack=held&pending=1&opening=1",
  );
  const box = taskBox(page);

  await openClaimedSession(page, reservation);
  await page.evaluate(() => window.__newTaskRealScreen?.deliverSnapshot());
  await page.evaluate(() => window.__newTaskChat?.deliverChatSnapshot());
  await expect
    .poll(() => chatTransport(page))
    .toEqual([
      "stream:chat.subscribe",
      "chat.snapshot",
      `chat.send ${FOLLOW_UP}`,
    ]);
  await expect(box).toHaveText("");
  expect(
    await page.evaluate(() => window.__newDraftShortcut?.createRequests()),
  ).toBe(1);
  expect((await storedComposerRow(page, reservation)) ?? "").not.toContain(
    FOLLOW_UP,
  );
});

test("Enter keeps both drafts and shows a notice when the create joins another window's text", async ({
  page,
}) => {
  const reservation = await enterFollowUpUnderCreateLock(
    page,
    `ack=held&pending=1&opening=1&prior=${encodeURIComponent(EARLIER)}`,
  );
  await expect(
    page.getByText("Couldn't confirm the send. Try again.", { exact: true }),
  ).toBeVisible();
  await openClaimedSession(page, reservation);
  await page.evaluate(() => window.__newTaskRealScreen?.deliverSnapshot());
  await page.evaluate(() => window.__newTaskChat?.deliverChatSnapshot());
  await expect(taskBox(page)).toHaveText(`${EARLIER}${FOLLOW_UP}`);
  await expect
    .poll(() => chatTransport(page))
    .toEqual(["stream:chat.subscribe", "chat.snapshot"]);
});
