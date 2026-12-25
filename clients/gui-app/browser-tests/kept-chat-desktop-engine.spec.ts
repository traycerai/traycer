import {
  expect,
  test as base,
  type BrowserType,
  type Page,
} from "@playwright/test";

import {
  ELECTRON_STARTUP_TIMEOUT_MS,
  launchElectronPageApp,
} from "./support/electron-app.ts";
import { centreOf, fixture, nextFrames } from "./support/fixtures.ts";

// A chat that is kept while another one is shown, in the engine the desktop app
// ships. `kept-thread-switch.spec.ts` and `kept-task-switch.spec.ts` hold what a
// person sees of a switch, in Playwright's Chrome. Two claims need this engine:
//
// - The page goes on. Chromium 156, which the app ships from Electron 45.8.1
//   on, stops the whole page when a box that is skipped (`content-visibility`)
//   holds a size container and its content changes. Every answer holds one.
//   Playwright's Chrome doesn't stop there.
// - Nothing in a hidden chat can be reached. What Tab, `focus()` and a selection
//   go round is the engine's decision, and it changes between versions.

const HIDDEN_CHAT =
  '[data-testid^="stable-tile-surface-record-"][aria-hidden="true"]';
const SHOWN_CHAT =
  '[data-testid^="stable-tile-surface-record-"][aria-hidden="false"]';

type ThreadName = "short" | "long";

/** By code, as a shortcut does it: a click would move the focus and drop the selection itself. */
async function show(page: Page, name: ThreadName): Promise<void> {
  await page.getByTestId(`strip-${name}`).evaluate((tab) => {
    if (tab instanceof HTMLElement) tab.click();
  });
  await page.waitForFunction(`window.__switchProbe.shown() === "${name}"`);
  await nextFrames(page, 10);
}

const START_PAGE_BOX = '[data-visible="true"] [data-testid="composer-editor"]';

/**
 * Sends a Start Page's first message and opens its task to an answered chat,
 * as `kept-task-switch.spec.ts` does.
 */
async function openTask(page: Page, digit: 1 | 2): Promise<void> {
  await page.locator(START_PAGE_BOX).click();
  await page.keyboard.insertText("Hello");
  const created = "window.__newTaskRealScreen.created()?.epicId ?? null";
  const earlier = await page.evaluate<string | null>(created);
  await page.keyboard.press("Enter");
  await page.waitForFunction(
    `![null, ${JSON.stringify(earlier)}].includes(${created})`,
  );
  if (digit === 1) {
    await page.evaluate(
      "window.__reserved = window.__newTaskRealScreen.reserved()",
    );
    await page.evaluate("window.__newTaskRealScreen.acknowledge()");
    await page.waitForFunction(
      "window.__newTaskRealScreen.claimsFor(window.__reserved.tabId, window.__reserved.epicId) === 1",
    );
    await page.evaluate("window.__newTaskRealScreen.grantOwnership()");
  }
  await page.waitForFunction(
    `window.__newTaskChat.transport().filter((line) => line === "stream:chat.subscribe").length === ${String(digit)}`,
  );
  await page.evaluate("window.__newTaskRealScreen.deliverSnapshot()");
  await page.evaluate("window.__newTaskChat.deliverChatSnapshot()");
  const paragraphs = Array.from(
    { length: 60 },
    (_unused, i) =>
      `Task ${String(digit)} paragraph ${String(i + 1)} of the answer.`,
  );
  await page.evaluate(
    `window.__newTaskChat.deliverChatReply(${JSON.stringify(paragraphs.join("\n\n"))})`,
  );
  await expect(page.locator(SHOWN_CHAT)).toContainText(
    `Task ${String(digit)} paragraph 60`,
  );
}

/** Opens a fixture page in an Electron of its own, for as long as `provide` takes. */
async function inElectron(
  options: {
    readonly chromium: BrowserType;
    readonly baseURL: string | undefined;
    readonly path: string;
    readonly isReady: (page: Page) => Promise<unknown>;
  },
  provide: (page: Page) => Promise<void>,
): Promise<void> {
  const { chromium, baseURL, path, isReady } = options;
  const app = await launchElectronPageApp({
    chromium,
    pageUrl: new URL(path, baseURL).href,
    isReady,
  });
  await provide(app.page);
  await app.close();
}

/**
 * One Electron for each test, as Playwright's own `page` is one fresh profile:
 * the pages here keep tabs and drafts in the storage they share, and a page
 * that stops takes no other test with it.
 */
const test = base.extend<{ threads: Page; tasks: Page }>({
  /** Both threads of `kept-thread-switch` kept, the short one shown. */
  threads: [
    async ({ playwright, baseURL }, provide) => {
      await inElectron(
        {
          chromium: playwright.chromium,
          baseURL,
          path: `${fixture("kept-thread-switch")}?steps=40`,
          isReady: async (page) => {
            await page.waitForFunction(
              "window.__switchProbe?.ready() === true",
            );
            await show(page, "long");
            await show(page, "short");
          },
        },
        provide,
      );
    },
    { timeout: ELECTRON_STARTUP_TIMEOUT_MS * 2 },
  ],
  /**
   * Two tasks open, the second shown. Their answers hold size containers, so a
   * page that stops may well do so in here, and the test fails all the same.
   */
  tasks: [
    async ({ playwright, baseURL }, provide) => {
      await inElectron(
        {
          chromium: playwright.chromium,
          baseURL,
          path: `${fixture("new-draft-shortcut")}?ack=held&started=1`,
          isReady: async (page) => {
            await openTask(page, 1);
            await page.keyboard.press("ControlOrMeta+N");
            await openTask(page, 2);
          },
        },
        provide,
      );
    },
    { timeout: ELECTRON_STARTUP_TIMEOUT_MS * 2 },
  ],
});

/**
 * Puts into the thread's last row, which is in view, a button and the two things
 * the focus can reach although no control is there: a wide block of code, and a
 * button in a shadow root.
 */
async function addToLastRow(page: Page, name: ThreadName): Promise<void> {
  await page.evaluate((thread) => {
    const row = Array.from(
      document.querySelectorAll(`[data-thread="${thread}"] [data-row-key]`),
    ).at(-1);
    if (row === undefined) throw new Error("the thread has no row");
    const button = document.createElement("button");
    button.dataset.testid = `button-${thread}`;
    button.dataset.clicks = "0";
    button.textContent = "Press";
    button.addEventListener("click", () => {
      button.dataset.clicks = String(Number(button.dataset.clicks) + 1);
    });
    const code = document.createElement("pre");
    code.dataset.testid = `wide-code-${thread}`;
    code.style.cssText = "width:200px;overflow-x:auto";
    code.textContent = "a line of code far wider than its box ".repeat(9);
    const island = document.createElement("div");
    island.dataset.testid = `island-${thread}`;
    island.attachShadow({ mode: "open" }).innerHTML =
      "<p>words in a shadow root</p><button>Press</button>";
    row.append(button, code, island);
  }, name);
  await nextFrames(page, 2);
}

type Place = "hidden chat" | "shown chat" | "elsewhere" | "where it was";

const PLACE_OF_FOCUS = `(() => {
  const at = document.activeElement;
  if (at?.closest('${HIDDEN_CHAT}, [data-surface-ref][data-visible="false"]')) return "hidden chat";
  return at?.closest('${SHOWN_CHAT}') ? "shown chat" : "elsewhere";
})()`;

function placeOfFocus(page: Page): Promise<Place> {
  return page.evaluate<Place>(PLACE_OF_FOCUS);
}

/**
 * Where each of 15 presses took the focus, as the page saw it. That is past the
 * shown chat and the hidden one beside it. A hidden chat that hands the focus
 * back leaves it "where it was", and whoever presses Tab is stuck there.
 *
 * Nothing is noted behind the end of the page. Electron puts the focus from
 * there on the first control by itself, which can be after the next press.
 */
async function walk(page: Page, key: "Tab" | "Shift+Tab"): Promise<Place[]> {
  const places = await page.evaluateHandle<Place[]>(`(() => {
    const places = [];
    let before = document.activeElement;
    const note = ({ key }) => {
      if (key !== "Tab") return;
      places.push(document.activeElement === before ? "where it was" : ${PLACE_OF_FOCUS});
      before = document.activeElement;
      if (before === document.body) window.removeEventListener("keyup", note);
    };
    window.addEventListener("keyup", note);
    return places;
  })()`);
  for (let i = 0; i < 15; i += 1) await page.keyboard.press(key);
  return places.jsonValue();
}

test("the page goes on when an answer grows in a hidden chat", async ({
  threads: page,
}) => {
  // All of it in one call: a call over DevTools in between hides the fault.
  const outcome = await page
    .evaluate(async (hiddenChat) => {
      const frames = async (count: number): Promise<void> => {
        for (let i = 0; i < count; i += 1) {
          await new Promise(requestAnimationFrame);
          await new Promise((resolve) => {
            setTimeout(resolve, 0);
          });
        }
      };
      // The caret matters: with it in an editable box, and not in a textarea,
      // the engine brings styles up to date once more in every frame.
      const box = document.createElement("div");
      box.contentEditable = "true";
      document.body.append(box);
      box.focus();
      await frames(3);
      let grown = 0;
      for (const answer of document.querySelectorAll(
        `${hiddenChat} [data-assistant-turn]`,
      )) {
        for (const kind of ["p", "li", "code", "td", "h2"]) {
          const text = answer.querySelector(kind)?.firstChild;
          if (!(text instanceof Text)) continue;
          // A text of the answer changes, a frame later a piece is added to it,
          // and one size is read. A second read would hide the fault.
          text.data = "A shorter text";
          await frames(1);
          const piece = document.createElement("div");
          piece.textContent = "A new piece";
          answer.append(piece);
          piece.getBoundingClientRect();
          await frames(2);
          grown += 1;
        }
      }
      box.remove();
      return grown > 0 ? "the page goes on" : "no answer grew";
    }, HIDDEN_CHAT)
    .catch((error: unknown) => String(error));
  expect(outcome).toBe("the page goes on");

  await show(page, "long");
  await expect(page.getByText("A new piece").last()).toBeVisible();
});

// Task 2 comes after task 1 in the page, so each walk meets the hidden one.
for (const { digit, key } of [
  { digit: 1, key: "Tab" },
  { digit: 2, key: "Shift+Tab" },
] as const) {
  test(`${key} and code never move the focus into the hidden one of two tasks`, async ({
    tasks: page,
  }) => {
    await page.keyboard.press(`Alt+Digit${String(digit)}`);
    await expect(page.locator(SHOWN_CHAT)).toContainText(
      `Task ${String(digit)} paragraph 60`,
    );
    await page
      .locator(`${SHOWN_CHAT} [data-chat-composer] [contenteditable="true"]`)
      .focus();
    const places = await walk(page, key);
    expect(places).not.toContain("hidden chat");
    expect(places).not.toContain("where it was");

    const took = await page.locator(HIDDEN_CHAT).evaluate((record) => {
      const candidates = Array.from(
        record.querySelectorAll<HTMLElement>(
          'button, a[href], [contenteditable="true"], [tabindex]',
        ),
      );
      // Whoever hears of a focus in a pane makes that pane the active one.
      let heard = 0;
      const hear = (event: Event): void => {
        if (event.target instanceof Node && record.contains(event.target)) {
          heard += 1;
        }
      };
      for (const type of ["focus", "focusin"])
        document.addEventListener(type, hear, { capture: true });
      const focused = candidates.filter((each) => {
        each.focus();
        return document.activeElement === each;
      });
      for (const type of ["focus", "focusin"])
        document.removeEventListener(type, hear, { capture: true });
      return { candidates: candidates.length, focused: focused.length, heard };
    });
    expect(took.candidates).toBeGreaterThan(3);
    expect(took).toMatchObject({ focused: 0, heard: 0 });
  });
}

test("nothing in a hidden chat takes a click", async ({ threads: page }) => {
  await show(page, "long");
  await addToLastRow(page, "long");
  const button = page.getByTestId("button-long");
  const { x, y } = await centreOf(button);

  await show(page, "short");
  await page.mouse.click(x, y);
  await nextFrames(page, 2);
  await expect(button).toHaveAttribute("data-clicks", "0");
  // Shown again it takes the same click, so the point was right.
  await show(page, "long");
  await page.mouse.click(x, y);
  await expect(button).toHaveAttribute("data-clicks", "1");
});

for (const { embedded, sandboxed } of [
  { embedded: "an embedded page", sandboxed: false },
  { embedded: "an embedded page in a process of its own", sandboxed: true },
]) {
  test(`Tab out of ${embedded} goes past a hidden chat`, async ({
    threads: page,
  }) => {
    for (const name of ["short", "long"] as const) {
      await show(page, name);
      await addToLastRow(page, name);
    }
    // In front of both threads, so that the hidden one, the first, comes next.
    // The window hears no key that is pressed in there.
    await page.evaluate(async (ownProcess) => {
      const frame = document.createElement("iframe");
      frame.title = "An embedded page";
      frame.srcdoc = "<button>In the page</button>";
      if (ownProcess) frame.setAttribute("sandbox", "");
      const loaded = new Promise((resolve) => {
        frame.addEventListener("load", resolve, { once: true });
      });
      document.body.prepend(frame);
      await loaded;
    }, sandboxed);

    await page.getByTitle("An embedded page").focus();
    const places = await walk(page, "Tab");
    expect(places).toContain("shown chat");
    expect(places).not.toContain("hidden chat");
    expect(places).not.toContain("where it was");
  });
}

test("the focus neither stays in a chat that is hidden nor comes back there by code", async ({
  threads: page,
}) => {
  await show(page, "long");
  await addToLastRow(page, "long");
  const code = page.getByTestId("wide-code-long");
  for (const target of [
    code,
    page.getByTestId("island-long").locator("button"),
  ]) {
    await show(page, "long");
    await target.focus();
    expect(await placeOfFocus(page)).toBe("shown chat");

    await show(page, "short");
    expect(await placeOfFocus(page)).toBe("elsewhere");
    await page.keyboard.press("ArrowRight");
    await page.keyboard.press("ArrowRight");
    await nextFrames(page, 10);
    expect(await code.evaluate((each) => each.scrollLeft)).toBe(0);

    await target.focus();
    expect(await placeOfFocus(page)).toBe("elsewhere");
  }
});

test("Tab goes on beside a chat that was hidden with the focus in it", async ({
  threads: page,
}) => {
  for (const { hidden, shown, key } of [
    // The long thread is the second in the page.
    { hidden: "short", shown: "long", key: "Tab" },
    { hidden: "long", shown: "short", key: "Shift+Tab" },
  ] as const) {
    await show(page, hidden);
    await addToLastRow(page, hidden);
    await page.getByTestId(`wide-code-${hidden}`).focus();
    await show(page, shown);
    await page.keyboard.press(key);
    expect(await placeOfFocus(page), key).toBe("shown chat");
  }
});

test("a selection gives none of a hidden chat's text", async ({
  threads: page,
}) => {
  await show(page, "long");
  await addToLastRow(page, "long");
  const selected = (): Promise<string> =>
    page.evaluate(() => document.getSelection()?.toString() ?? "");

  // Made before the chat is hidden.
  for (const { element, words } of [
    { element: page.getByTestId("wide-code-long"), words: "a line of code" },
    {
      element: page.getByTestId("island-long").locator("p"),
      words: "words in a shadow root",
    },
  ]) {
    await element.evaluate((node) => {
      document.getSelection()?.selectAllChildren(node);
    });
    expect(await selected()).toContain(words);
    await show(page, "short");
    expect(await selected()).toBe("");
    await show(page, "long");
  }

  // Made while it is hidden, over the whole page.
  await show(page, "short");
  await page.evaluate(() => {
    document.getSelection()?.selectAllChildren(document.body);
  });
  await nextFrames(page, 2);
  expect(await selected()).not.toContain("a line of code");
  expect(await selected()).not.toBe("");
});
