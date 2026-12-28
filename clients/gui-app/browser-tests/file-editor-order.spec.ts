import { expect, test, type Page } from "@playwright/test";
import { fixture, holdFrames, nextFrames } from "./support/fixtures.ts";

const first = "const first = 1;";
const second = "const second = 2;";
const original = first + "\n" + second;

function lines(page: Page) {
  return page.locator("diffs-container [data-content] > [data-line]");
}

async function start(page: Page, mode: string) {
  await page.goto(fixture("diff-edit-focus") + "?file&" + mode);
  await lines(page)
    .first()
    .click({ position: { x: 1, y: 8 } });
  await expect(page.locator("#test-state")).toHaveAttribute(
    "data-attached",
    "true",
  );
}

async function checkFile(page: Page, content: string) {
  const state = page.locator("#test-state");
  await expect(state).toHaveAttribute("data-model", content);
  await expect
    .poll(() => lines(page).allTextContents())
    .toEqual(content.split("\n"));
  await expect(state).toHaveAttribute("data-saved", content);
  await expect(state).toHaveAttribute("data-status", "clean");
}

async function overlappingComposition(page: Page) {
  await start(page, "plain");
  await nextFrames(page, 3);
  const cdp = await page.context().newCDPSession(page);
  const compose = (text: string) =>
    cdp.send("Input.imeSetComposition", {
      text,
      selectionStart: text.length,
      selectionEnd: text.length,
    });
  await compose("日本");
  // Let the first edit's deferred focus finish inside the next preedit.
  const resume = await holdFrames(page);
  await cdp.send("Input.insertText", { text: "日本" });
  await compose("g");
  await resume.evaluate((play) => play());
  await nextFrames(page, 3);
  await compose("ご");
  await nextFrames(page, 2);
  return { cdp, compose };
}

test("delayed focus keeps the second composition at its insertion point", async ({
  page,
}) => {
  const { cdp, compose } = await overlappingComposition(page);
  await compose("語");
  await cdp.send("Input.insertText", { text: "語" });
  await checkFile(page, "日本語" + original);
});

test("Escape cancels the second composition and releases the caret", async ({
  page,
}) => {
  const { compose } = await overlappingComposition(page);
  await page.keyboard.press("Escape");
  // CDP has no candidate panel to cancel the preedit on Escape.
  await compose("");
  await page.keyboard.type("a");
  await checkFile(page, "日本a" + original);
});

test("leaving during composition lets the next click place the caret", async ({
  page,
}) => {
  await overlappingComposition(page);
  await page.locator("#wrap").focus();
  await expect(page.locator("#wrap")).toBeFocused();
  await lines(page)
    .last()
    .click({ position: { x: 1, y: 8 } });
  await nextFrames(page, 3);
  await page.keyboard.type("x");
  await checkFile(page, "日本ご" + first + "\nx" + second);
});

test("clicking after focus places the caret on the clicked line", async ({
  page,
}) => {
  await start(page, "plain");
  await lines(page)
    .last()
    .click({ position: { x: 1, y: 8 } });
  await nextFrames(page, 3);
  await page.keyboard.type("x");
  await checkFile(page, first + "\nx" + second);
});

for (const commit of [false, true]) {
  test(
    "clicks after a wrap redraw place the caret " +
      (commit ? "with a later insert" : "without a composition end"),
    async ({ page }) => {
      await start(page, "plain");
      const cdp = await page.context().newCDPSession(page);
      await cdp.send("Input.imeSetComposition", {
        text: "あ",
        selectionStart: 1,
        selectionEnd: 1,
      });
      await nextFrames(page, 2);
      // Replace the rows without moving focus. Chromium drops the preedit.
      await page.locator("#wrap").dispatchEvent("click");
      await nextFrames(page, 4);
      if (commit) await cdp.send("Input.insertText", { text: "あ" });
      const prefix = (commit ? "あ" : "") + first + "\n";
      await lines(page)
        .last()
        .click({ position: { x: 1, y: 8 } });
      await nextFrames(page, 4);
      await page.keyboard.type("x");
      await checkFile(page, prefix + "x" + second);
      await page.keyboard.press("ArrowRight");
      await lines(page)
        .last()
        .click({ position: { x: 1, y: 8 } });
      await nextFrames(page, 4);
      await page.keyboard.type("z");
      await checkFile(page, prefix + "zx" + second);
    },
  );
}

test("an ordinary key after a dropped composition end unlocks the next click", async ({
  page,
}) => {
  await start(page, "plain");
  await nextFrames(page, 4);
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Input.imeSetComposition", {
    text: "あ",
    selectionStart: 1,
    selectionEnd: 1,
  });
  await nextFrames(page, 2);
  await lines(page)
    .last()
    .click({ position: { x: 1, y: 8 } });
  await nextFrames(page, 4);
  await page.keyboard.type("x");
  await nextFrames(page, 4);
  // The first click can be consumed by the input method. The next one must work.
  await page.keyboard.press("ArrowRight");
  await lines(page)
    .last()
    .click({ position: { x: 1, y: 8 } });
  await nextFrames(page, 4);
  await page.keyboard.type("z");
  await expect(lines(page).last()).toHaveText(/^zx?const second = 2;$/);
  await expect(page.locator("#test-state")).toHaveAttribute(
    "data-saved",
    /\nzx?const second = 2;$/,
  );
});

for (const data of ["", "あ"]) {
  test(
    "a late composition end after Wrap " +
      (data ? "replaces the selection once" : "leaves the selection intact"),
    async ({ page }) => {
      await start(page, "plain");
      await page.keyboard.press("Shift+End");
      const cdp = await page.context().newCDPSession(page);
      await cdp.send("Input.imeSetComposition", {
        text: "あ",
        selectionStart: 1,
        selectionEnd: 1,
      });
      await nextFrames(page, 2);
      const editable = await page
        .locator("diffs-container [data-content]")
        .elementHandle();
      await page.locator("#wrap").dispatchEvent("click");
      await nextFrames(page, 4);
      // Chromium drops the end here. Other input methods can still deliver it.
      await editable.evaluate(
        (el, text) =>
          el.dispatchEvent(
            new CompositionEvent("compositionend", {
              data: text,
              bubbles: true,
            }),
          ),
        data,
      );
      if (data) {
        await checkFile(page, data + "\n" + second);
      } else {
        const state = page.locator("#test-state");
        await expect(state).toHaveAttribute("data-model", original);
        await expect(lines(page)).toHaveText([first, second]);
        await expect(state).toHaveAttribute("data-status", "clean");
        await expect(state).toHaveAttribute("data-saved", "");
      }
    },
  );
}

for (const mode of ["cold", "missing", "plain"]) {
  test(
    "first keys reach the screen, model and autosave in order with " +
      mode +
      " highlighting",
    async ({ page }) => {
      const errors: string[] = [];
      const failures: string[] = [];
      page.on("console", (msg) => {
        if (msg.text().includes("[diffs/editor] grammar unavailable"))
          failures.push(msg.text());
      });
      page.on("pageerror", (error) => errors.push(error.message));
      await start(page, mode);
      await page.keyboard.type("abc");
      if (mode === "cold") {
        for (const key of "def") {
          await nextFrames(page, 2);
          await page.keyboard.type(key);
        }
      }
      const edited = (mode === "cold" ? "abcdef" : "abc") + original;
      await checkFile(page, edited);
      if (mode === "missing") {
        await page.keyboard.press("ControlOrMeta+z");
        await checkFile(page, original);
        await page.keyboard.press("ControlOrMeta+Shift+z");
        await checkFile(page, edited);
      }
      if (mode === "cold")
        await expect(
          lines(page).first().locator("span[style]").first(),
        ).toBeAttached();
      expect(failures).toHaveLength(mode === "missing" ? 1 : 0);
      expect(errors).toEqual([]);
    },
  );
}

test("edits keep their range when the grammar never loads", async ({
  page,
  context,
}) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await start(page, "missing");
  await page.keyboard.press("Shift+End");
  await page.keyboard.type("abc");
  await page.keyboard.press("Enter");
  await page.keyboard.type("X");
  await page.keyboard.press("Backspace");
  await page.evaluate(() => navigator.clipboard.writeText("pasted"));
  await page.keyboard.press("ControlOrMeta+v");
  await checkFile(page, "abc\npasted\n" + second);
  await page.keyboard.press("ControlOrMeta+z");
  await checkFile(page, "abc\n\n" + second);
  await page.keyboard.press("ControlOrMeta+Shift+z");
  await checkFile(page, "abc\npasted\n" + second);
});

for (const text of ["日本", "é"]) {
  test(
    "composing " + text + " advances the next insertion without highlighting",
    async ({ page, context }) => {
      await start(page, "missing");
      const cdp = await context.newCDPSession(page);
      await nextFrames(page, 4);
      if (text === "é")
        await cdp.send("Input.dispatchKeyEvent", {
          type: "rawKeyDown",
          key: "Dead",
          code: "Quote",
        });
      await cdp.send("Input.imeSetComposition", {
        text,
        selectionStart: text.length,
        selectionEnd: text.length,
      });
      await cdp.send("Input.insertText", { text });
      if (text === "é")
        await cdp.send("Input.dispatchKeyEvent", {
          type: "keyUp",
          key: "Dead",
          code: "Quote",
        });
      await page.keyboard.type("abc");
      await checkFile(page, text + "abc" + original);
    },
  );
}

test("two carets advance together while the grammar is unavailable", async ({
  page,
}) => {
  await start(page, "missing");
  await page.keyboard.press("ControlOrMeta+d");
  await page.keyboard.press("ControlOrMeta+d");
  await page.keyboard.type("abc");
  await checkFile(page, original.replaceAll("const", "abc"));
});

test("undo and redo restore the full file after typing inside a line", async ({
  page,
}) => {
  await start(page, "missing");
  await page.keyboard.press("ArrowRight");
  await page.keyboard.press("ArrowRight");
  await page.keyboard.type("abc");
  const edited = original.slice(0, 2) + "abc" + original.slice(2);
  await checkFile(page, edited);
  await page.keyboard.press("ControlOrMeta+z");
  await checkFile(page, original);
  await page.keyboard.press("ControlOrMeta+Shift+z");
  await checkFile(page, edited);
});
