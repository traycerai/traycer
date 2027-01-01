import { expect, test, type CDPSession, type Page } from "@playwright/test";
import { fixture, nextFrames } from "./support/fixtures.ts";

// New Task's shortcut, then typing at once. Playwright's `page.keyboard` waits
// for each key's acknowledgement, which hides the race between the new Start
// Page's editor and the keys already queued behind the shortcut; these specs
// send the chord and the keys over CDP without waiting between them. The page
// is `src/__tests__/browser/new-draft-shortcut.tsx` (the real keybinding
// provider, tab host and landing composer).

declare global {
  interface Window {
    __focusAfterShortcutTask?: {
      readonly surface: string | null;
      readonly editorFocused: boolean;
    };
    __newDraftShortcut?: {
      readonly holdWorktree: (suspended: boolean) => void;
      readonly syncDraft: () => void;
      readonly backToFirst: () => void;
      readonly beginMove: () => void;
      readonly returnDraft: () => void;
      readonly writerAttached: () => boolean;
      readonly restoreFocusedTask: () => void;
      readonly activeSurface: () => string | null;
      readonly activeDraftIntro: () => string | null;
      readonly introOf: (surface: string) => string | null;
      readonly editorText: (surface: string) => string | null;
      readonly storedText: (surface: string) => string | null;
      readonly closedHere: (surface: string) => boolean;
      readonly heldOwnershipReads: () => number;
      readonly settleOwnershipReads: (
        outcome: "personal" | "network-error",
      ) => void;
      readonly createRequests: () => number;
      readonly createdMessages: () => ReadonlyArray<string | null>;
      readonly setComputerState: (
        state: "online" | "disconnected" | "offline",
      ) => void;
    };
  }
}

const FOCUSED_EDITOR =
  '[data-surface-kind="draft"][data-focused="true"] [data-testid="composer-editor"][contenteditable="true"]';
const TWELVE_KEYS = "abcdefghijkl";

interface KeyEvent {
  readonly type: "keyDown" | "keyUp" | "rawKeyDown";
  readonly key: string;
  readonly code: string;
  readonly windowsVirtualKeyCode: number;
  readonly modifiers?: number;
  readonly text?: string;
  readonly unmodifiedText?: string;
}

const CTRL_N: readonly KeyEvent[] = [
  {
    type: "rawKeyDown",
    key: "Control",
    code: "ControlLeft",
    windowsVirtualKeyCode: 17,
    modifiers: 2,
  },
  {
    type: "rawKeyDown",
    key: "n",
    code: "KeyN",
    windowsVirtualKeyCode: 78,
    modifiers: 2,
  },
  {
    type: "keyUp",
    key: "n",
    code: "KeyN",
    windowsVirtualKeyCode: 78,
    modifiers: 2,
  },
  {
    type: "keyUp",
    key: "Control",
    code: "ControlLeft",
    windowsVirtualKeyCode: 17,
  },
];

const ENTER: readonly KeyEvent[] = [
  {
    type: "keyDown",
    key: "Enter",
    code: "Enter",
    windowsVirtualKeyCode: 13,
    text: "\r",
    unmodifiedText: "\r",
  },
  { type: "keyUp", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13 },
];

function charEvents(char: string): readonly KeyEvent[] {
  if (char === "!") {
    return [
      {
        type: "keyDown",
        key: "!",
        code: "Digit1",
        windowsVirtualKeyCode: 49,
        modifiers: 8,
        text: "!",
        unmodifiedText: "1",
      },
      {
        type: "keyUp",
        key: "!",
        code: "Digit1",
        windowsVirtualKeyCode: 49,
        modifiers: 8,
      },
    ];
  }
  const code = `Key${char.toUpperCase()}`;
  const vk = char.toUpperCase().charCodeAt(0);
  return [
    {
      type: "keyDown",
      key: char,
      code,
      windowsVirtualKeyCode: vk,
      text: char,
      unmodifiedText: char,
    },
    { type: "keyUp", key: char, code, windowsVirtualKeyCode: vk },
  ];
}

/** Every event is sent before any is acknowledged, in order. */
async function queue(
  cdp: CDPSession,
  events: readonly KeyEvent[],
): Promise<void> {
  await Promise.all(
    events.map((event) => cdp.send("Input.dispatchKeyEvent", event)),
  );
}

function typed(text: string): readonly KeyEvent[] {
  return [...text].flatMap(charEvents);
}

async function open(
  page: Page,
  ownership: "cached" | "held",
): Promise<{ readonly cdp: CDPSession; readonly first: string }> {
  await page.goto(
    `${fixture("new-draft-shortcut")}${ownership === "held" ? "?ownership=held" : ""}`,
  );
  const editor = page.locator(FOCUSED_EDITOR);
  await expect(editor).toBeVisible();
  await editor.click();
  await page.keyboard.type("seed");
  await expect(editor).toHaveText("seed");
  const first = await activeSurface(page);
  return { cdp: await page.context().newCDPSession(page), first };
}

async function activeSurface(page: Page): Promise<string> {
  const surface = await page.evaluate(() =>
    window.__newDraftShortcut?.activeSurface(),
  );
  if (surface === null || surface === undefined) {
    throw new Error("no focused Start Page");
  }
  return surface;
}

/**
 * Waits for the new task the shortcut opened and returns its surface: the
 * focused one that is none of `previous`.
 */
async function newSurface(
  page: Page,
  ...previous: readonly string[]
): Promise<string> {
  await expect
    .poll(async () => {
      const surface = await page.evaluate(() =>
        window.__newDraftShortcut?.activeSurface(),
      );
      return surface === undefined ||
        surface === null ||
        previous.includes(surface)
        ? null
        : surface;
    })
    .not.toBeNull();
  return activeSurface(page);
}

function textOf(page: Page, surface: string): Promise<string | null> {
  return page.evaluate(
    (ref) => window.__newDraftShortcut?.editorText(ref) ?? null,
    surface,
  );
}

function heldReads(page: Page): Promise<number> {
  return page.evaluate(
    () => window.__newDraftShortcut?.heldOwnershipReads() ?? -1,
  );
}

function settle(
  page: Page,
  outcome: "personal" | "network-error",
): Promise<void> {
  return page.evaluate((result) => {
    window.__newDraftShortcut?.settleOwnershipReads(result);
  }, outcome);
}

function sendButton(page: Page, surface: string) {
  return page
    .locator(`[data-surface-ref="${surface}"]`)
    .getByRole("button", { name: "Send" });
}

function createRequests(page: Page): Promise<number> {
  return page.evaluate(() => window.__newDraftShortcut?.createRequests() ?? -1);
}

test("a warm window: the shortcut and 12 keys queued at once all reach the new Start Page's editor", async ({
  page,
}) => {
  const { cdp, first } = await open(page, "cached");

  await queue(cdp, [...CTRL_N, ...typed(TWELVE_KEYS)]);

  const surface = await newSurface(page, first);
  await expect.poll(() => textOf(page, surface)).toBe(TWELVE_KEYS);
  // The first Start Page remains open beside the fresh one, with its text
  // untouched by the queued keys.
  expect(
    await page.evaluate(
      (ref) => window.__newDraftShortcut?.closedHere(ref) ?? false,
      first,
    ),
  ).toBe(false);
  expect(
    await page.evaluate(
      (ref) => window.__newDraftShortcut?.storedText(ref) ?? null,
      first,
    ),
  ).toBe("seed");
});

test("an ownership read in flight with no cached answer: every queued key arrives, the editor is focused", async ({
  page,
}) => {
  const { cdp, first } = await open(page, "held");
  await expect.poll(() => heldReads(page)).toBeGreaterThan(0);

  await queue(cdp, [...CTRL_N, ...typed(TWELVE_KEYS)]);

  const surface = await newSurface(page, first);
  await expect.poll(() => textOf(page, surface)).toBe(TWELVE_KEYS);
  await expect(
    page.locator(
      `[data-surface-ref="${surface}"] [data-testid="composer-editor"]`,
    ),
  ).toBeFocused();
  expect(await heldReads(page)).toBeGreaterThan(0);
  await expect(sendButton(page, surface)).toBeDisabled();

  await settle(page, "personal");

  await expect(sendButton(page, surface)).toBeEnabled();
  expect(await textOf(page, surface)).toBe(TWELVE_KEYS);
});

test("a failing ownership read refetched on each mount: keys arrive, Send follows the read, no error shows", async ({
  page,
}) => {
  const { cdp, first } = await open(page, "held");
  await expect.poll(() => heldReads(page)).toBeGreaterThan(0);
  await settle(page, "network-error");
  await expect.poll(() => heldReads(page)).toBe(0);

  await queue(cdp, CTRL_N);
  const surface = await newSurface(page, first);
  await expect.poll(() => heldReads(page)).toBe(1);

  await queue(cdp, typed(TWELVE_KEYS));
  await expect.poll(() => textOf(page, surface)).toBe(TWELVE_KEYS);
  await expect(sendButton(page, surface)).toBeDisabled();

  await settle(page, "network-error");

  await expect(sendButton(page, surface)).toBeEnabled();
  expect(await heldReads(page)).toBe(0);
  const composer = page.locator(`[data-surface-ref="${surface}"]`);
  await expect(composer.getByRole("alert")).toHaveCount(0);
  await expect(composer.getByText(/owner|owns|ownership|network/i)).toHaveCount(
    0,
  );
});

test("the read settling mid-word and mid-composition loses, moves and doubles nothing", async ({
  page,
}) => {
  const { cdp, first } = await open(page, "held");
  await expect.poll(() => heldReads(page)).toBeGreaterThan(0);

  await queue(cdp, CTRL_N);
  const surface = await newSurface(page, first);
  await queue(cdp, typed("hel"));
  await expect.poll(() => textOf(page, surface)).toBe("hel");
  await settle(page, "personal");
  await expect.poll(() => heldReads(page)).toBe(0);
  await queue(cdp, typed("lo!"));
  await expect.poll(() => textOf(page, surface)).toBe("hello!");
  await nextFrames(page, 2);
  expect(await textOf(page, surface)).toBe("hello!");

  // A new task reads again (the answer is not cached while held reads settle
  // as personal only for the reads in flight), giving a read to settle in the
  // middle of a composition. The open new task holds text, so the shortcut
  // opens a fresh one directly.
  await queue(cdp, CTRL_N);
  const second = await newSurface(page, first, surface);
  await expect(
    page.locator(
      `[data-surface-ref="${second}"] [data-testid="composer-editor"]`,
    ),
  ).toBeFocused();
  await cdp.send("Input.imeSetComposition", {
    text: "wor",
    selectionStart: 3,
    selectionEnd: 3,
  });
  await expect.poll(() => textOf(page, second)).toBe("wor");
  await settle(page, "personal");
  await expect.poll(() => heldReads(page)).toBe(0);
  await cdp.send("Input.insertText", { text: "world" });

  await expect.poll(() => textOf(page, second)).toBe("world");
  await nextFrames(page, 2);
  expect(await textOf(page, second)).toBe("world");
});

test("a worktree still being checked explains why Enter did not start the task", async ({
  page,
}) => {
  await page.goto(`${fixture("new-draft-shortcut")}?opening=1`);
  const editor = page.locator(FOCUSED_EDITOR);
  await editor.click();
  await page.keyboard.type("first");
  const send = sendButton(page, await activeSurface(page));
  await expect(send).toBeEnabled();
  const hint = page.getByRole("tooltip", {
    name: "Checking whether the worktree is available.",
  });
  // The worktree changes after the last paint. Press before React can draw
  // the disabled button, so the action itself has to report the refusal.
  await editor.evaluate((node) => {
    window.__newDraftShortcut?.holdWorktree(true);
    node.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "Enter",
        code: "Enter",
        bubbles: true,
        cancelable: true,
      }),
    );
  });
  await expect(send).toBeDisabled();
  await expect(hint).toBeVisible();
  expect(await page.locator("[data-sonner-toast]").count()).toBe(0);
  await page.keyboard.press("Escape");
  await expect(hint).toHaveCount(0);
  await page.keyboard.press("Enter");
  await expect(hint).toBeVisible();
  await page.keyboard.press("Enter");
  await send.click({ force: true });
  await expect(hint).toHaveCount(1);
  expect(await page.locator("[data-sonner-toast]").count()).toBe(0);
  expect(await createRequests(page)).toBe(0);
  await expect(editor).toHaveText("first");
  await page.evaluate(() => window.__newDraftShortcut?.holdWorktree(false));
  await expect(send).toBeEnabled();
  await expect(hint).toHaveCount(0);
  expect(await createRequests(page)).toBe(0);
  await send.click();
  await expect.poll(() => createRequests(page)).toBe(1);
  expect(await page.locator("[data-sonner-toast]").count()).toBe(0);
});

async function confirmComposition(page: Page, cdp: CDPSession): Promise<void> {
  await cdp.send("Input.imeSetComposition", {
    text: "日本",
    selectionStart: 2,
    selectionEnd: 2,
  });
  await nextFrames(page, 2);
  // A closed tooltip can hide an earlier refusal. Observe the whole commit.
  const readNotices = await page.evaluateHandle(() => {
    const notices: string[] = [];
    const observer = new MutationObserver(() => {
      for (const node of document.querySelectorAll(
        '[role="tooltip"], [data-send-off] [role="status"], [data-sonner-toast]',
      )) {
        if (node.textContent) notices.push(node.textContent);
      }
    });
    observer.observe(document.body, {
      childList: true,
      subtree: true,
      characterData: true,
    });
    return () => {
      observer.disconnect();
      return notices;
    };
  });
  await page.keyboard.press("Enter");
  await nextFrames(page, 2);
  expect(await createRequests(page)).toBe(0);
  await cdp.send("Input.insertText", { text: "日本" });
  await nextFrames(page, 2);
  expect(await readNotices.evaluate((finish) => finish())).toEqual([]);
  expect(await createRequests(page)).toBe(0);
  await expect(page.locator(FOCUSED_EDITOR)).toHaveText("seed日本");
}

test("a composing Enter keeps the text when Send is ready", async ({
  page,
}) => {
  const { first, cdp } = await open(page, "cached");
  await expect(sendButton(page, first)).toBeEnabled();
  await confirmComposition(page, cdp);
  await page.keyboard.press("Enter");
  await expect.poll(() => createRequests(page)).toBe(1);
});

test("Enter confirms composition silently and a refused Send can explain itself again", async ({
  page,
}) => {
  const { cdp, first } = await open(page, "held");
  await expect.poll(() => heldReads(page)).toBeGreaterThan(0);
  const send = sendButton(page, first);
  const hint = page.getByRole("tooltip", {
    name: "Still checking who owns this computer.",
  });
  await confirmComposition(page, cdp);
  expect(await textOf(page, first)).toBe("seed日本");
  await send.click({ force: true });
  await expect(hint).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(hint).toHaveCount(0);
  await page.locator(FOCUSED_EDITOR).click();
  await page.keyboard.press("Enter");
  await expect(hint).toBeVisible();
  expect(await createRequests(page)).toBe(0);
});

test("Enter while the ownership read is in flight sends nothing, now or after the read settles", async ({
  page,
}) => {
  const { cdp, first } = await open(page, "held");
  await expect.poll(() => heldReads(page)).toBeGreaterThan(0);

  await queue(cdp, CTRL_N);
  const surface = await newSurface(page, first);
  await queue(cdp, typed("hi"));
  await expect.poll(() => textOf(page, surface)).toBe("hi");
  const send = sendButton(page, surface);
  await expect(send).toBeDisabled();
  const hint = page.getByRole("tooltip", {
    name: "Still checking who owns this computer.",
  });
  await page.keyboard.down("Enter");
  await nextFrames(page, 2);
  expect(await createRequests(page)).toBe(0);
  await expect(hint).toBeVisible();

  await settle(page, "personal");
  await expect.poll(() => heldReads(page)).toBe(0);
  await expect(send).toBeEnabled();
  await expect(hint).toHaveCount(0);
  await page.keyboard.down("Enter");
  await page.keyboard.up("Enter");
  await nextFrames(page, 2);
  expect(await createRequests(page)).toBe(0);
  expect(await textOf(page, surface)).toBe("hi");

  await queue(cdp, ENTER);

  await expect.poll(() => createRequests(page)).toBe(1);
});

test("a warm window: the new Start Page's editor holds focus before the task that handled the shortcut ends", async ({
  page,
}) => {
  const { cdp, first } = await open(page, "cached");
  await page.evaluate(() => {
    window.addEventListener(
      "keydown",
      (event) => {
        if (!event.ctrlKey || event.key.toLowerCase() !== "n") return;
        // This microtask is queued behind the keybinding provider's listener
        // and runs before the task that handled the shortcut ends: the new
        // editor already holds focus, so the next key is dispatched to it.
        queueMicrotask(() => {
          const surface = window.__newDraftShortcut?.activeSurface() ?? null;
          const holder = document.activeElement?.closest(
            '[data-testid="composer-editor"]',
          );
          window.__focusAfterShortcutTask = {
            surface,
            editorFocused:
              surface !== null &&
              holder?.closest(`[data-surface-ref="${surface}"]`) !== null &&
              holder?.closest(`[data-surface-ref="${surface}"]`) !== undefined,
          };
        });
      },
      true,
    );
  });

  await queue(cdp, CTRL_N);

  await expect
    .poll(() => page.evaluate(() => window.__focusAfterShortcutTask ?? null))
    .not.toBeNull();
  const recorded = await page.evaluate(() => window.__focusAfterShortcutTask);
  expect(recorded?.surface).not.toBe(first);
  expect(recorded?.editorFocused).toBe(true);
});

test("a warm window: Enter on a typed Start Page sends", async ({ page }) => {
  const { cdp, first } = await open(page, "cached");
  await queue(cdp, CTRL_N);
  const surface = await newSurface(page, first);
  await queue(cdp, typed("go"));
  await expect.poll(() => textOf(page, surface)).toBe("go");

  await queue(cdp, ENTER);

  await expect.poll(() => createRequests(page)).toBe(1);
});

test("a warm window: the shortcut opens a new task, marked as one, on the start page with no bot greeting", async ({
  page,
}) => {
  const { cdp, first } = await open(page, "cached");
  await expect
    .poll(() =>
      page.evaluate(() => window.__newDraftShortcut?.activeDraftIntro()),
    )
    .toBeNull();

  await queue(cdp, CTRL_N);

  const surface = await newSurface(page, first);
  await expect
    .poll(() =>
      page.evaluate(() => window.__newDraftShortcut?.activeDraftIntro()),
    )
    .toBe("task");
  const drawn = page.locator(`[data-surface-ref="${surface}"]`);
  await expect(drawn.locator("[data-landing-hero]")).toBeVisible();
  await expect(drawn.locator('[data-composer-placement="top"]')).toBeVisible();
});

test("a warm window: the shortcut again goes back to the open new task and opens no second one", async ({
  page,
}) => {
  const { cdp, first } = await open(page, "cached");
  await queue(cdp, CTRL_N);
  const surface = await newSurface(page, first);

  await queue(cdp, CTRL_N);
  await nextFrames(page, 10);

  expect(await activeSurface(page)).toBe(surface);
});

test("a warm window: the shortcut on a new task with text opens a fresh empty draft beside it", async ({
  page,
}) => {
  const { cdp, first } = await open(page, "cached");
  await queue(cdp, CTRL_N);
  const typedTask = await newSurface(page, first);
  await expect
    .poll(() =>
      page.evaluate(() => window.__newDraftShortcut?.activeDraftIntro()),
    )
    .toBe("task");
  await expect(
    page.locator(
      `[data-surface-ref="${typedTask}"] [data-testid="composer-editor"]`,
    ),
  ).toBeFocused();
  await page.keyboard.type("first prompt");
  await expect.poll(() => textOf(page, typedTask)).toBe("first prompt");

  await queue(cdp, CTRL_N);

  const fresh = await newSurface(page, first, typedTask);
  await expect(
    page.locator(
      `[data-surface-ref="${fresh}"] [data-testid="composer-editor"]`,
    ),
  ).toBeFocused();
  expect(await textOf(page, fresh)).toBe("");
  await expect
    .poll(() =>
      page.evaluate(
        (ref) => window.__newDraftShortcut?.closedHere(ref) ?? false,
        typedTask,
      ),
    )
    .toBe(false);
  await expect
    .poll(() =>
      page.evaluate(
        (ref) => window.__newDraftShortcut?.storedText(ref) ?? null,
        typedTask,
      ),
    )
    .toBe("first prompt");
  expect(
    await page.evaluate(
      (ref) => window.__newDraftShortcut?.introOf(ref) ?? null,
      typedTask,
    ),
  ).toBe("task");
});

test("a draft returned to the same tab shows and edits the returned document", async ({
  page,
}) => {
  const { cdp, first } = await open(page, "cached");
  await queue(cdp, CTRL_N);
  const surface = await newSurface(page, first);
  const editor = page.locator(FOCUSED_EDITOR);
  const stored = () =>
    page.evaluate((ref) => window.__newDraftShortcut?.storedText(ref), surface);
  await expect(editor).toBeFocused();
  await page.keyboard.type("original");
  await expect.poll(stored).toBe("original");
  await page.evaluate(() => window.__newDraftShortcut?.beginMove());
  // This edit belongs to the move's separate recovery draft.
  await page.keyboard.type(" late");
  await expect(editor).toHaveText("original late");
  await page.evaluate(() => window.__newDraftShortcut?.returnDraft());
  await expect(editor).toHaveText("original");
  await expect
    .poll(() =>
      page.evaluate(() => window.__newDraftShortcut?.writerAttached()),
    )
    .toBe(true);
  await editor.click();
  await page.keyboard.press("End");
  await page.keyboard.type(" returned");
  await expect(editor).toHaveText("original returned");
  await expect.poll(stored).toBe("original returned");
});

test("a saved draft keeps its editor, selection, undo and composition through row updates", async ({
  page,
}) => {
  await page.goto(`${fixture("new-draft-shortcut")}?saved`);
  const cdp = await page.context().newCDPSession(page);
  const editor = page.locator(FOCUSED_EDITOR);
  await expect(editor).toHaveText("seed");
  const first = await activeSurface(page);
  await editor.click();
  await page.keyboard.press("End");
  const original = await editor.elementHandle();
  const sync = () =>
    page.evaluate(() => window.__newDraftShortcut?.syncDraft());
  const stored = () =>
    page.evaluate((ref) => window.__newDraftShortcut?.storedText(ref), first);
  await expect.poll(stored).toBe("seed");
  await page.keyboard.press("Shift+ArrowLeft");
  await sync();
  expect(await page.evaluate(() => window.getSelection()?.toString())).toBe(
    "d",
  );
  await page.keyboard.type("k");
  await expect(editor).toHaveText("seek");
  await expect.poll(stored).toBe("seek");
  await sync();
  await page.keyboard.press("Control+z");
  await expect(editor).toHaveText("seed");
  await expect.poll(stored).toBe("seed");
  await page.keyboard.press("End");
  await cdp.send("Input.imeSetComposition", {
    text: "in",
    selectionStart: 2,
    selectionEnd: 2,
  });
  await expect(editor).toHaveText("seedin");
  await sync();
  await cdp.send("Input.insertText", { text: "ing" });
  await expect(editor).toHaveText("seeding");
  await queue(cdp, CTRL_N);
  await newSurface(page, first);
  await page.evaluate(() => window.__newDraftShortcut?.backToFirst());
  await expect.poll(() => activeSurface(page)).toBe(first);
  await expect(editor).toHaveText("seeding");
  expect(
    await editor.evaluate((node, previous) => node === previous, original),
  ).toBe(true);
});

test("a typed New task waits for its computer when another starts serving", async ({
  page,
}) => {
  const { first, cdp } = await open(page, "cached");
  await page.evaluate(() =>
    window.__newDraftShortcut?.setComputerState("online"),
  );
  const box = page.locator(`[data-surface-ref="${first}"]`);
  const send = sendButton(page, first);
  const host = box.getByRole("button", { name: /^Host:/ });
  await expect(send).toBeEnabled();
  const model = box.getByRole("button", { name: /GPT-/ }).first();
  await expect(model).toBeVisible();
  const picked = await model.innerText();
  for (const state of ["disconnected", "offline"] as const) {
    await page.evaluate(
      (phase) => window.__newDraftShortcut?.setComputerState(phase),
      state,
    );
    await expect(send).toBeDisabled();
    await expect(host).toHaveText(/new-draft-shortcut-fixture.*Connecting/);
    await expect(
      box.getByText("project", { exact: true }).first(),
    ).toBeVisible();
    await expect(model).toHaveText(picked, { useInnerText: true });
    const reason = page.getByRole("tooltip", {
      name: /Connecting to new-draft-shortcut-fixture/,
    });
    await send.hover();
    await expect(reason).toBeVisible();
    await page.mouse.move(0, 0);
    await page.keyboard.press("Escape");
    await expect(reason).toHaveCount(0);
    await queue(cdp, ENTER);
    await nextFrames(page, 2);
    expect(await createRequests(page)).toBe(0);
  }
  await page.evaluate(() =>
    window.__newDraftShortcut?.setComputerState("online"),
  );
  await expect(send).toBeEnabled();
  expect(await createRequests(page)).toBe(0);
  expect(await textOf(page, first)).toBe("seed");
  await queue(cdp, ENTER);
  await expect.poll(() => createRequests(page)).toBe(1);
});
