import { expect, test, type Locator, type Page } from "@playwright/test";
import { boxOf, fixture, nextFrames, type Point } from "./support/fixtures.ts";

// A click puts the cursor into a text, and the next key, double click or drag
// comes while the page is still busy. ProseMirror checks the selection 20 ms
// after it got focus, because a browser can put the cursor somewhere else on
// focus. By then that check is overdue. It must not undo what the person has
// just done, and it must still bring the cursor back when the browser misplaced
// it. `prosemirror-view` does both from 1.42.9 on, and our patch of 1.42.3 takes
// that over.
// jsdom cannot decide it: the browser moves the cursor, and it orders input,
// timers and `selectionchange`.

declare global {
  interface Navigator {
    readonly scheduling: { readonly isInputPending: () => boolean };
  }
}

interface Surface {
  readonly name: string;
  readonly open: (page: Page) => Promise<Locator>;
}

// A trace asks the page before each input, and a page that is busy until that
// input comes can't answer. CI records none; a local run does by default.
test.use({ trace: "off" });

const LINE = "mitte zwei one";
const BUSY = "the page is busy";
const CHECK_OVERDUE_MS = 30;

const ARTIFACT: Surface = {
  name: "artifact",
  open: async (page) => {
    await page.goto(fixture("collaboration-caret-line-end"));
    return page.locator("#editor-host .ProseMirror p").nth(1);
  },
};
const MESSAGE_BOX: Surface = {
  name: "message box",
  open: async (page) => {
    await page.goto(fixture("caret-rests"));
    return page.getByRole("textbox", { name: "Message" }).locator("p");
  },
};
const SURFACES = [ARTIFACT, MESSAGE_BOX];

/** Each key after a click at one end of the line, and the line once "!" is typed. */
const KEYS = [
  { at: "start", key: "End", typed: "mitte zwei one!" },
  { at: "start", key: "ArrowRight", typed: "m!itte zwei one" },
  { at: "start", key: "Shift+End", typed: "!" },
  { at: "start", key: "Shift+ArrowRight", typed: "!itte zwei one" },
  { at: "end", key: "Home", typed: "!mitte zwei one" },
  { at: "end", key: "ArrowLeft", typed: "mitte zwei on!e" },
  { at: "end", key: "Shift+Home", typed: "!" },
  { at: "end", key: "Shift+ArrowLeft", typed: "mitte zwei on!" },
] as const;

/** Presses keys one after the other, each once the last one is taken over. */
async function pressInTurn(page: Page, keys: readonly string[]): Promise<void> {
  for (const key of keys) {
    await page.keyboard.press(key);
    await nextFrames(page, 3);
  }
}

/** Writes the line anew, and takes the focus away with the cursor at `at`. */
async function writeLine(
  page: Page,
  line: Locator,
  at: "start" | "end",
): Promise<void> {
  await line.click();
  await nextFrames(page, 3);
  await pressInTurn(page, ["End", "Shift+Home"]);
  await page.keyboard.type(LINE);
  await expect(line).toHaveText(LINE);
  await pressInTurn(page, [at === "start" ? "Home" : "End"]);
  await line.evaluate(({ ownerDocument }) => {
    const { activeElement } = ownerDocument;
    if (activeElement instanceof HTMLElement) activeElement.blur();
  });
}

async function endOf(line: Locator, at: "start" | "end"): Promise<Point> {
  const { x, y, width, height } = await boxOf(line);
  return { x: at === "start" ? x + 1 : x + width - 2, y: y + height / 2 };
}

/** Where the browser has its cursor in the line. */
async function cursorIn(line: Locator): Promise<number | null> {
  return line.evaluate((element) => {
    const selection = element.ownerDocument.getSelection();
    return selection !== null && element.contains(selection.focusNode)
      ? selection.focusOffset
      : null;
  });
}

/**
 * Gives the editor focus, and sends `next` while the page is busy: from the
 * moment named in `busyFrom` until the check after focus is overdue and `next`
 * is waiting. Chrome reports a new selection with its next frame, so only from
 * "frame" on has the editor read the one that came with the focus.
 */
async function focusThenWhileBusy(
  page: Page,
  focus: () => Promise<void>,
  busyFrom: "focusin" | "mouseup" | "frame",
  next: () => Promise<void>,
): Promise<void> {
  await page.evaluate(
    ({ from, message, overdueMs }) => {
      window.addEventListener(
        "focusin",
        () => {
          const overdueAt = performance.now() + overdueMs;
          const stayBusy = (): void => {
            console.warn(message);
            while (
              performance.now() < overdueAt ||
              !navigator.scheduling.isInputPending()
            );
          };
          if (from === "focusin") stayBusy();
          else if (from === "mouseup")
            window.addEventListener("mouseup", stayBusy, { once: true });
          else requestAnimationFrame(() => setTimeout(stayBusy));
        },
        { once: true },
      );
    },
    { from: busyFrom, message: BUSY, overdueMs: CHECK_OVERDUE_MS },
  );
  const busy = page.waitForEvent("console", (entry) => entry.text() === BUSY);
  const focused = focus();
  await busy;
  await Promise.all([focused, next()]);
  await nextFrames(page, 3);
}

for (const { name, open } of SURFACES)
  for (const busyFrom of ["mouseup", "frame"] as const)
    test(`${name}: a key after a click moves the cursor, page busy from the ${busyFrom} on`, async ({
      page,
    }) => {
      const line = await open(page);
      for (const { at, key, typed } of KEYS) {
        // The click moves the cursor from the other end of the line.
        await writeLine(page, line, at === "start" ? "end" : "start");
        const { x, y } = await endOf(line, at);
        await focusThenWhileBusy(
          page,
          () => page.mouse.click(x, y),
          busyFrom,
          () => page.keyboard.press(key),
        );
        await page.keyboard.type("!");
        await expect.soft(line, `${key} at the ${at}`).toHaveText(typed);
      }
    });

for (const { name, open } of SURFACES)
  test(`${name}: a double click selects its word on a busy page`, async ({
    page,
  }) => {
    const line = await open(page);
    await writeLine(page, line, "end");
    const { x, y } = await endOf(line, "start");
    await focusThenWhileBusy(
      page,
      () => page.mouse.click(x, y),
      "frame",
      async () => {
        await page.mouse.down({ clickCount: 2 });
        await page.mouse.up({ clickCount: 2 });
      },
    );
    await page.keyboard.type("!");
    await expect(line).toHaveText("! zwei one");
  });

for (const { name, open } of SURFACES) {
  test(`${name}: a drag that gives the focus on a busy page selects what it passes`, async ({
    page,
  }) => {
    const line = await open(page);
    await writeLine(page, line, "end");
    const from = await endOf(line, "start");
    const to = await endOf(line, "end");
    const cdp = await page.context().newCDPSession(page);
    await page.mouse.move(from.x, from.y);
    await focusThenWhileBusy(
      page,
      () => page.mouse.down(),
      "frame",
      async () => {
        // `page.mouse` asks the page about a drag before it sends a move, and a
        // busy page doesn't answer.
        await Promise.all(
          (["mouseMoved", "mouseReleased"] as const).map((type) =>
            cdp.send("Input.dispatchMouseEvent", {
              type,
              ...to,
              button: "left",
              buttons: type === "mouseMoved" ? 1 : 0,
              clickCount: type === "mouseMoved" ? 0 : 1,
            }),
          ),
        );
      },
    );
    await page.keyboard.type("!");
    await expect(line).toHaveText("!");
  });

  test(`${name}: an input method started after a click on a busy page writes at the click`, async ({
    page,
  }) => {
    const line = await open(page);
    await writeLine(page, line, "end");
    const { x, y } = await endOf(line, "start");
    const cdp = await page.context().newCDPSession(page);
    const compose = (text: string) =>
      cdp.send("Input.imeSetComposition", {
        text,
        selectionStart: text.length,
        selectionEnd: text.length,
      });
    await focusThenWhileBusy(
      page,
      () => page.mouse.click(x, y),
      "frame",
      async () => {
        // An input method takes its keys: the page only sees code 229.
        await cdp.send("Input.dispatchKeyEvent", {
          type: "rawKeyDown",
          key: "Process",
          windowsVirtualKeyCode: 229,
        });
        await compose("に");
      },
    );
    await expect(line).toHaveText(`に${LINE}`);
    await compose("日本");
    await expect(line).toHaveText(`日本${LINE}`);
    await cdp.send("Input.insertText", { text: "日本" });
    await page.keyboard.type("!");
    await expect(line).toHaveText(`日本!${LINE}`);
  });
}

test("a click into another box right after the focus leaves the cursor there, and the message box keeps its own", async ({
  page,
}) => {
  const line = await MESSAGE_BOX.open(page);
  await writeLine(page, line, "end");
  const { x, y } = await endOf(line, "start");
  const after = page.getByRole("textbox", { name: "One line" });
  const target = await boxOf(after);
  await focusThenWhileBusy(
    page,
    () => page.mouse.click(x, y),
    "frame",
    () => page.mouse.click(target.x + target.width - 2, target.y + 5),
  );
  await expect(after).toBeFocused();
  await page.keyboard.type("!");
  await expect(after).toHaveValue("a line!");
  await page.keyboard.press("Shift+Tab");
  await expect.poll(() => cursorIn(line)).toBe(0);
  await nextFrames(page, 3);
  await page.keyboard.type("?");
  await expect(line).toHaveText(`?${LINE}`);
});

/**
 * Leaves the message box with the cursor after "mitte", for the box after it.
 * Nothing is clicked in the message box: a click says where the cursor goes.
 */
async function leaveAfterFirstWord(page: Page): Promise<Locator> {
  const line = await MESSAGE_BOX.open(page);
  const after = page.getByRole("textbox", { name: "One line" });
  await after.click();
  await pressInTurn(page, ["Shift+Tab"]);
  await page.keyboard.type(LINE);
  await pressInTurn(
    page,
    Array.from(" zwei one", () => "ArrowLeft"),
  );
  await expect.poll(() => cursorIn(line)).toBe("mitte".length);
  await after.click();
  await expect.poll(() => cursorIn(line)).toBe(null);
  return line;
}

test("the cursor is back where it was when the focus returns without a click", async ({
  page,
}) => {
  const line = await leaveAfterFirstWord(page);
  await page.keyboard.press("Shift+Tab");
  await expect.poll(() => cursorIn(line)).toBe("mitte".length);
  await nextFrames(page, 3);
  await page.keyboard.type("!");
  await expect(line).toHaveText("mitte! zwei one");
});

test("the check after focus brings the cursor back by itself", async ({
  page,
}) => {
  const line = await leaveAfterFirstWord(page);
  // The editor hears of no selection, so only the check can see this one.
  await page.evaluate(() => {
    window.addEventListener(
      "selectionchange",
      (event) => {
        event.stopImmediatePropagation();
      },
      { capture: true },
    );
  });
  await page.keyboard.press("Shift+Tab");
  await expect.poll(() => cursorIn(line)).toBe("mitte".length);
});

test("a click on a busy page moves the cursor when the focus has just returned", async ({
  page,
}) => {
  const line = await leaveAfterFirstWord(page);
  const { x, y } = await endOf(line, "end");
  const box = page.getByRole("textbox", { name: "Message" });
  await focusThenWhileBusy(
    page,
    () => box.evaluate((element: HTMLElement) => element.focus()),
    "focusin",
    () => page.mouse.click(x, y),
  );
  await page.keyboard.type("!");
  await expect(line).toHaveText(`${LINE}!`);
});
