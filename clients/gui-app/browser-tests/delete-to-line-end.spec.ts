import { expect, test, type Page } from "@playwright/test";

import { fixture } from "./support/fixtures.ts";

// Cmd+Fn+Delete (a real Meta+Delete) deletes from the caret to the end of the
// line in every kind of text box, through the real `installDeleteToLineEnd`
// on the window. jsdom has no layout, `Selection.modify` or `execCommand`, so only a
// real browser can say what "the end of the line" reaches in each box and
// whether the box's own undo and its framework see the deletion.
//
// Drives `src/__tests__/browser/delete-to-line-end.html`.

declare global {
  interface Window {
    __deleteToLineEndFixture?: {
      setTiptapContent: (html: string) => void;
      focusTiptapIn: (needle: string, offset: number) => void;
      tiptapHtml: () => string;
      tiptapUndo: () => void;
      focusShadowText: (textIndex: number, offset: number) => void;
      shadowHtml: () => string;
    };
    __claimedKeydown: Promise<void> | undefined;
  }
}

const THREE_LINES = "test line 1\ntest line 2\ntest line 3";
const AFTER_TEST_ON_LINE_TWO = THREE_LINES.indexOf("test line 2") + 4;
const LONG_LINE =
  "alpha beta gamma delta epsilon zeta eta theta iota kappa lambda mu";

test.beforeEach(async ({ page }) => {
  await page.goto(fixture("delete-to-line-end"));
  await page.waitForFunction(
    () => window.__deleteToLineEndFixture !== undefined,
  );
});

async function setTextareaCaret(
  page: Page,
  selector: string,
  value: string,
  selection: { start: number; end: number },
): Promise<void> {
  await page.evaluate(
    ({ selector, value, selection }) => {
      const field = document.querySelector<HTMLTextAreaElement>(selector);
      if (field === null) throw new Error(`no ${selector}`);
      field.value = value;
      field.focus();
      field.setSelectionRange(selection.start, selection.end);
    },
    { selector, value, selection },
  );
}

async function placeTiptapCaretAfterTest(
  page: Page,
  content: string,
): Promise<void> {
  await page.evaluate((html) => {
    window.__deleteToLineEndFixture?.setTiptapContent(html);
    window.__deleteToLineEndFixture?.focusTiptapIn("test line 2", 4);
  }, content);
  // TipTap moves focus and the DOM caret on a later frame; a key pressed
  // before that lands at the wrong place.
  await page.waitForFunction(() => {
    const selection = window.getSelection();
    return (
      selection !== null &&
      selection.isCollapsed &&
      selection.anchorOffset === 4 &&
      selection.anchorNode?.textContent === "test line 2"
    );
  });
}

async function pressCmdFnDelete(page: Page): Promise<void> {
  await page.keyboard.press("Meta+Delete");
}

async function nativeUndo(page: Page): Promise<void> {
  // What the desktop app's Edit > Undo menu item runs in the focused field.
  // eslint-disable-next-line @typescript-eslint/no-deprecated -- the same editing command the menu runs
  await page.evaluate(() => document.execCommand("undo"));
}

test("a textarea loses the rest of its line, and native undo restores it", async ({
  page,
}) => {
  const textarea = page.locator("#plain");
  await setTextareaCaret(page, "#plain", THREE_LINES, {
    start: AFTER_TEST_ON_LINE_TWO,
    end: AFTER_TEST_ON_LINE_TWO,
  });

  await pressCmdFnDelete(page);
  await expect(textarea).toHaveValue("test line 1\ntest\ntest line 3");

  await nativeUndo(page);
  await expect(textarea).toHaveValue(THREE_LINES);
});

test("at the end of a line, the next line joins up", async ({ page }) => {
  const endOfLineOne = THREE_LINES.indexOf("\n");
  await setTextareaCaret(page, "#plain", THREE_LINES, {
    start: endOfLineOne,
    end: endOfLineOne,
  });

  await pressCmdFnDelete(page);

  await expect(page.locator("#plain")).toHaveValue(
    "test line 1test line 2\ntest line 3",
  );
});

test("on a wrapped line only the first visible row is deleted", async ({
  page,
}) => {
  const textarea = page.locator("#plain");
  await setTextareaCaret(page, "#plain", LONG_LINE, { start: 0, end: 0 });

  await pressCmdFnDelete(page);

  const remaining = await textarea.inputValue();
  expect(remaining.length).toBeGreaterThan(0);
  expect(remaining.length).toBeLessThan(LONG_LINE.length);
  expect(LONG_LINE.endsWith(remaining)).toBe(true);
});

test("a selection is deleted as it stands, without extending", async ({
  page,
}) => {
  await setTextareaCaret(page, "#plain", THREE_LINES, { start: 0, end: 5 });

  await pressCmdFnDelete(page);

  await expect(page.locator("#plain")).toHaveValue(
    "line 1\ntest line 2\ntest line 3",
  );
});

test("a single-line input deletes to its end", async ({ page }) => {
  await page.evaluate(() => {
    const input = document.querySelector<HTMLInputElement>("#single-line");
    if (input === null) throw new Error("no input");
    input.value = "hello world again";
    input.focus();
    input.setSelectionRange(6, 6);
  });

  await pressCmdFnDelete(page);

  await expect(page.locator("#single-line")).toHaveValue("hello ");
});

test("a React-controlled textarea's state follows the deletion", async ({
  page,
}) => {
  await page.evaluate((caret) => {
    const textarea = document.querySelector<HTMLTextAreaElement>("#controlled");
    if (textarea === null) throw new Error("no textarea");
    textarea.focus();
    textarea.setSelectionRange(caret, caret);
  }, AFTER_TEST_ON_LINE_TWO);

  await pressCmdFnDelete(page);

  await expect(page.locator("#controlled")).toHaveValue(
    "test line 1\ntest\ntest line 3",
  );
  await expect(page.locator("#controlled-state")).toHaveText(
    "test line 1\ntest\ntest line 3",
  );
});

test("an input that stops its keys bubbling still deletes, and its state follows", async ({
  page,
}) => {
  await page.evaluate(() => {
    const input = document.querySelector<HTMLInputElement>("#stopping");
    if (input === null) throw new Error("no input");
    input.focus();
    input.setSelectionRange(6, 6);
  });

  await pressCmdFnDelete(page);

  await expect(page.locator("#stopping")).toHaveValue("hello ");
  await expect(page.locator("#stopping-state")).toHaveText("hello ");
});

test("TipTap paragraphs lose only the tail of the caret's paragraph, and the editor's undo restores it", async ({
  page,
}) => {
  const html = (middle: string) =>
    `<p>test line 1</p><p>${middle}</p><p>test line 3</p>`;
  await placeTiptapCaretAfterTest(page, html("test line 2"));

  await pressCmdFnDelete(page);
  await expect
    .poll(() =>
      page.evaluate(() => window.__deleteToLineEndFixture?.tiptapHtml()),
    )
    .toBe(html("test"));

  await page.evaluate(() => window.__deleteToLineEndFixture?.tiptapUndo());
  await expect
    .poll(() =>
      page.evaluate(() => window.__deleteToLineEndFixture?.tiptapHtml()),
    )
    .toBe(html("test line 2"));
});

test("TipTap hard breaks lose only the tail of the caret's line, and the editor's undo restores it", async ({
  page,
}) => {
  const html = (middle: string) =>
    `<p>test line 1<br>${middle}<br>test line 3</p>`;
  await placeTiptapCaretAfterTest(page, html("test line 2"));

  await pressCmdFnDelete(page);
  await expect
    .poll(() =>
      page.evaluate(() => window.__deleteToLineEndFixture?.tiptapHtml()),
    )
    .toBe(html("test"));

  await page.evaluate(() => window.__deleteToLineEndFixture?.tiptapUndo());
  await expect
    .poll(() =>
      page.evaluate(() => window.__deleteToLineEndFixture?.tiptapHtml()),
    )
    .toBe(html("test line 2"));
});

test("a contenteditable in a shadow root deletes to the end of its line", async ({
  page,
}) => {
  await page.evaluate(() =>
    window.__deleteToLineEndFixture?.focusShadowText(1, 4),
  );

  await pressCmdFnDelete(page);

  await expect
    .poll(() =>
      page.evaluate(() => window.__deleteToLineEndFixture?.shadowHtml()),
    )
    .toBe("test line 1<br>test<br>test line 3");
});

test("a field whose own keydown handler claimed the key is left untouched", async ({
  page,
}) => {
  await setTextareaCaret(page, "#claimed", THREE_LINES, {
    start: AFTER_TEST_ON_LINE_TWO,
    end: AFTER_TEST_ON_LINE_TWO,
  });
  // The listener is armed before the press, so the page having seen the
  // keydown means the key has reached the field's handler.
  await page.evaluate(() => {
    window.__claimedKeydown = new Promise<void>((resolve) =>
      window.addEventListener("keydown", () => resolve(), { once: true }),
    );
  });

  await pressCmdFnDelete(page);
  await page.evaluate(() => {
    const keydownSeen = window.__claimedKeydown;
    if (keydownSeen === undefined) {
      throw new Error("the keydown listener was never installed");
    }
    return keydownSeen;
  });

  await expect(page.locator("#claimed")).toHaveValue(THREE_LINES);
});
